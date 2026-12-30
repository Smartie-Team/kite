import {
  AutoDiscovery,
  AutoDiscoveryAction,
  createClient,
  MatrixError,
  OAuth2,
  OAuthGrantType,
  type LoginResponse,
  type SSOFlow,
  type ValidatedAuthMetadata,
} from "matrix-js-sdk";
import { tr } from "@/i18n";
import { APP_HOMEPAGE, APP_NAME } from "@/config";
import { authRedirectUrl, isNative, isTouch, platform, runWebAuth } from "@/platform";
import { keptDevice, saveSession } from "./session";

export interface ServerInfo {
  domain: string;
  baseUrl: string;
  /** Present when the server delegates sign-in to an OAuth 2.0 provider. */
  oauth?: ValidatedAuthMetadata;
  password: boolean;
  sso?: SSOFlow;
}

/**
 * Introduces Kite to a server that signs people in with OAuth. When it refuses, the error says why in the server's own words.
 * Matrix wants the first two grants from every app, and with them a redirect, also when the sign-in goes by QR code.
 */
export async function registerApp(oauth: ValidatedAuthMetadata, more: OAuthGrantType[] = []): Promise<string> {
  const res = await fetch(oauth.registration_endpoint!, {
    method: "POST",
    headers: { "Accept": "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: APP_NAME,
      // Servers compare this with the redirect address: the same host on the web, the host in reverse for the apps.
      client_uri: isNative ? APP_HOMEPAGE : `${location.origin}/`,
      application_type: isNative ? "native" : "web",
      grant_types: [OAuthGrantType.AuthorizationCode, OAuthGrantType.RefreshToken, ...more],
      redirect_uris: [authRedirectUrl()],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  const text = await res.text().catch(() => "");
  let body: { client_id?: string; error?: string; error_description?: string } = {};
  try {
    body = JSON.parse(text) as typeof body;
  } catch { /* Some refusals are plain text. A whole web page isn't worth showing. */ }
  if (res.ok && body.client_id) return body.client_id;
  const why = body.error_description ?? body.error ?? (/^\s*[<{]/.test(text) ? "" : text.trim().slice(0, 200));
  throw new Error(tr`The server didn't accept ${APP_NAME}${why ? `: ${why}` : ` (${res.status})`}`);
}

const DEVICE_NAME = `${APP_NAME} ${platform === "ios" ? "iPhone" : platform === "mac" ? "Mac" : isTouch ? "Mobile Web" : "Web"}`;

/** Accepts "matrix.org", "https://hs.example" or "@me:matrix.org". */
export function domainFromInput(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith("@") && trimmed.includes(":")) return trimmed.slice(trimmed.indexOf(":") + 1);
  return trimmed.replace(/\/+$/, "");
}

export async function discoverServer(input: string): Promise<ServerInfo> {
  const domain = domainFromInput(input);
  if (!domain) throw new Error(tr`Enter a homeserver`);
  let baseUrl: string;
  if (/^https?:\/\//.test(domain)) {
    baseUrl = domain;
  } else if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(domain)) {
    baseUrl = `http://${domain.includes(":") ? domain : `${domain}:8008`}`;
  } else {
    const config = await AutoDiscovery.findClientConfig(domain);
    const hs = config["m.homeserver"];
    if (hs.state === AutoDiscoveryAction.SUCCESS && hs.base_url) baseUrl = hs.base_url;
    else if (hs.state === AutoDiscoveryAction.PROMPT) baseUrl = `https://${domain}`;
    else throw new Error(tr`Can't find a Matrix server at ${domain}`);
  }

  const probe = createClient({ baseUrl });
  try {
    await probe.getVersions();
  } catch {
    throw new Error(tr`Can't reach a Matrix server at ${domain}`);
  }
  const [oauth, flows] = await Promise.all([
    probe.getAuthMetadata().catch(() => undefined),
    probe.loginFlows().catch(() => ({ flows: [] })),
  ]);
  return {
    domain,
    baseUrl,
    oauth,
    password: flows.flows.some((f) => f.type === "m.login.password"),
    sso: flows.flows.find((f) => f.type === "m.login.sso") as SSOFlow | undefined,
  };
}

/**
 * For sessions the homeserver issues itself. Never ask it for a refresh token: the SDK only refreshes
 * OAuth sessions, so an expiring token would sign the user out within minutes.
 */
async function storeLogin(server: ServerInfo, res: LoginResponse): Promise<void> {
  await saveSession(
    { userId: res.user_id, deviceId: res.device_id, baseUrl: res.well_known?.["m.homeserver"]?.base_url ?? server.baseUrl },
    { accessToken: res.access_token },
  );
}

/** The password lets us set up encryption right after sign-in without asking again. Memory only. */
let recentPassword: { value: string; at: number } | null = null;
export function takeRecentPassword(): string | null {
  const p = recentPassword && Date.now() - recentPassword.at < 5 * 60_000 ? recentPassword.value : null;
  recentPassword = null;
  return p;
}

export async function loginWithPassword(server: ServerInfo, user: string, password: string): Promise<void> {
  const client = createClient({ baseUrl: server.baseUrl });
  const identifier = user.includes("@") && !user.startsWith("@")
    ? { type: "m.id.thirdparty", medium: "email", address: user.trim() }
    : { type: "m.id.user", user: user.trim() };
  const res = await client.loginRequest({
    type: "m.login.password",
    identifier,
    password,
    device_id: keptDevice(server, user),
    initial_device_display_name: DEVICE_NAME,
  } as Parameters<typeof client.loginRequest>[0]);
  recentPassword = { value: password, at: Date.now() };
  await storeLogin(server, res);
}

/** Registration stages we can complete without leaving the app. */
export interface RegistrationNeeds {
  token: boolean;
  terms: { name: string; url: string }[];
  /** Set when the server demands something (captcha, email) that only its own web page can do. */
  fallbackUrl?: string;
}

interface UiaBody {
  session?: string;
  flows?: { stages: string[] }[];
  completed?: string[];
  params?: Record<string, { policies?: Record<string, Record<string, { name: string; url: string } | string>> }>;
}

const SUPPORTED_STAGES = new Set(["m.login.dummy", "m.login.registration_token", "m.login.terms"]);

export async function register(
  server: ServerInfo,
  username: string,
  password: string,
  answers: { token?: string; acceptedTerms?: boolean },
): Promise<RegistrationNeeds | "done"> {
  const client = createClient({ baseUrl: server.baseUrl });
  let auth: Record<string, unknown> | undefined;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await client.registerRequest({
        username: username.trim().toLowerCase(),
        password,
        initial_device_display_name: DEVICE_NAME,
        auth: auth as never,
      });
      if (!res.access_token || !res.device_id) throw new Error(tr`The server created the account but did not sign in. Please log in.`);
      recentPassword = { value: password, at: Date.now() };
      await storeLogin(server, { user_id: res.user_id, access_token: res.access_token, device_id: res.device_id } as LoginResponse);
      return "done";
    } catch (e) {
      if (!(e instanceof MatrixError) || e.httpStatus !== 401 || !(e.data as UiaBody).flows) throw e;
      const uia = e.data as UiaBody;
      if (e.errcode) throw e;
      const done = uia.completed ?? [];
      const flow = uia.flows?.find((f) => f.stages.every((s) => done.includes(s) || SUPPORTED_STAGES.has(s)));
      if (!flow) {
        const next = uia.flows?.[0]?.stages.find((s) => !done.includes(s)) ?? "";
        return { token: false, terms: [], fallbackUrl: client.getFallbackAuthUrl(next, uia.session ?? "") };
      }
      const stage = flow.stages.find((s) => !done.includes(s));
      if (!stage) throw e;
      if (stage === "m.login.registration_token" && !answers.token) return { token: true, terms: [] };
      if (stage === "m.login.terms" && !answers.acceptedTerms) {
        const policies = Object.values(uia.params?.["m.login.terms"]?.policies ?? {});
        const terms = policies.flatMap((p) => {
          const doc = p.en ?? Object.values(p).find((v) => typeof v === "object");
          return doc && typeof doc === "object" ? [{ name: doc.name, url: doc.url }] : [];
        });
        return { token: false, terms };
      }
      auth = { type: stage, session: uia.session, ...(stage === "m.login.registration_token" ? { token: answers.token } : {}) };
    }
  }
  throw new Error(tr`The server kept asking for more steps. Try another homeserver.`);
}

const PENDING = "kite.pendingAuth";
interface PendingAuth {
  kind: "oauth" | "sso";
  server: ServerInfo;
  state: string;
  redirectUri: string;
  clientId?: string;
  deviceId?: string;
  codeVerifier?: string;
}

/** Starts a browser-based sign-in. Resolves true once a session is stored, false if the page is navigating away. */
export async function startBrowserLogin(server: ServerInfo, opts: { idpId?: string; signUp?: boolean } = {}): Promise<boolean> {
  const redirectUri = authRedirectUrl();
  const state = crypto.randomUUID();
  let url: string;
  let pending: PendingAuth;
  if (server.oauth) {
    const clientId = await registerApp(server.oauth);
    const kept = keptDevice(server);
    const oauth = new OAuth2(server.oauth, { clientId, ...(kept ? { deviceId: kept } : {}) });
    url = await oauth.generateAuthorizationCodeGrantUrl(state, redirectUri, "query", opts.signUp ? "create" : undefined);
    pending = { kind: "oauth", server, state, redirectUri, clientId, deviceId: oauth.context.deviceId, codeVerifier: oauth.context.codeVerifier };
  } else {
    const target = new URL(redirectUri);
    target.searchParams.set("state", state);
    url = createClient({ baseUrl: server.baseUrl }).getSsoLoginUrl(target.toString(), "sso", opts.idpId);
    pending = { kind: "sso", server, state, redirectUri };
  }
  sessionStorage.setItem(PENDING, JSON.stringify(pending));
  const callback = await runWebAuth(url);
  if (!callback) return false;
  await completeBrowserLogin(callback);
  return true;
}

/** Finishes a sign-in from the callback URL. Returns false if the URL is not a sign-in callback. */
export async function completeBrowserLogin(callbackUrl: string): Promise<boolean> {
  const params = new URL(callbackUrl).searchParams;
  const code = params.get("code");
  const loginToken = params.get("loginToken");
  const error = params.get("error");
  if (!code && !loginToken && !error) return false;
  const raw = sessionStorage.getItem(PENDING);
  sessionStorage.removeItem(PENDING);
  if (!raw) return false;
  const pending = JSON.parse(raw) as PendingAuth;
  // The state proves this callback belongs to the sign-in we started, not one an attacker crafted.
  if (params.get("state") !== pending.state) throw new Error(tr`Sign-in could not be verified. Please try again.`);
  if (error) throw new Error(params.get("error_description") ?? tr`Sign-in was cancelled`);

  if (pending.kind === "sso" && loginToken) {
    const client = createClient({ baseUrl: pending.server.baseUrl });
    const res = await client.loginRequest({
      type: "m.login.token",
      token: loginToken,
      device_id: keptDevice(pending.server),
      initial_device_display_name: DEVICE_NAME,
    } as Parameters<typeof client.loginRequest>[0]);
    await storeLogin(pending.server, res);
    return true;
  }
  if (pending.kind !== "oauth" || !code || !pending.server.oauth || !pending.clientId) return false;
  const oauth = new OAuth2(pending.server.oauth, {
    clientId: pending.clientId,
    deviceId: pending.deviceId,
    codeVerifier: pending.codeVerifier,
  });
  const tokens = await oauth.completeAuthorizationCodeGrant(code, pending.redirectUri);
  const who = await createClient({ baseUrl: pending.server.baseUrl, accessToken: tokens.access_token }).whoami();
  await saveSession(
    { userId: who.user_id, deviceId: who.device_id ?? oauth.context.deviceId, baseUrl: pending.server.baseUrl, oauthClientId: pending.clientId },
    { accessToken: tokens.access_token, refreshToken: tokens.refresh_token },
  );
  return true;
}

export function authErrorMessage(e: unknown): string {
  if (e instanceof MatrixError) {
    switch (e.errcode) {
      case "M_FORBIDDEN":
        return tr`Wrong username or password`;
      case "M_USER_DEACTIVATED":
        return tr`This account has been deactivated`;
      case "M_LIMIT_EXCEEDED":
        return tr`Too many attempts. Wait a moment and try again.`;
      case "M_USER_IN_USE":
        return tr`That username is taken`;
      case "M_INVALID_USERNAME":
        return tr`Usernames can contain only a-z, 0-9 and . _ = - /`;
      case "M_EXCLUSIVE":
        return tr`That username is reserved`;
      case "M_WEAK_PASSWORD":
        return tr`Choose a stronger password`;
    }
    return e.data.error ?? e.message;
  }
  return e instanceof Error ? e.message : tr`Something went wrong`;
}
