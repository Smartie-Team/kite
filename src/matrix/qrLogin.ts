/**
 * Signing in with a QR code (MSC4108). Either device may show the code and the other scans it.
 * The new device gets its own session through OAuth, and the encryption secrets travel over an encrypted channel.
 */
import { tr } from "@/i18n";
import { createClient, OAuthGrantType, type MatrixClient } from "matrix-js-sdk";
import {
  ClientRendezvousFailureReason as Client,
  linkNewDeviceByGeneratingQR,
  MSC4108FailureReason as Proto,
  MSC4108RendezvousSession,
  MSC4108SecureChannel,
  MSC4108SignInWithQR,
  signInByGeneratingQR,
  type RendezvousFailureReason,
} from "matrix-js-sdk/lib/rendezvous";
import { discoverServer, registerApp } from "./auth";
import { keepSecretsBundle, saveSession } from "./session";

export interface QrUi {
  showCode(data: Uint8Array): void;
  /** Shows the two digits the user types on the other device. */
  showCheck(digits: string): void;
  /** Resolves once the user has typed the two digits shown on the other device. */
  askCheck(digits: string): Promise<void>;
  /** The account's sign-in service wants the user to approve the new device. */
  askApproval(url: string): Promise<void>;
  /** On the new device: the approval page shows this code too. */
  waitForApproval(userCode?: string): void;
  waiting(): void;
}

const MESSAGES: Partial<Record<RendezvousFailureReason, string>> = {
  [Client.Expired]: tr`The code expired. Start again.`,
  [Client.HomeserverLacksSupport]: tr`This homeserver doesn't offer sign-in with a QR code`,
  [Client.InsecureChannelDetected]: tr`The connection between your devices isn't private. Start again, and don't scan codes other people send you.`,
  [Client.OtherDeviceNotSignedIn]: tr`The other device isn't signed in`,
  [Client.OtherDeviceAlreadySignedIn]: tr`The other device is already signed in`,
  [Client.UserDeclined]: tr`The other device declined`,
  [Client.ETagMissing]: tr`Something in this browser, such as a privacy extension, blocks sign-in with a QR code`,
  [Proto.AuthorizationExpired]: tr`The approval took too long. Start again.`,
  [Proto.DeviceNotFound]: tr`The new device didn't finish signing in`,
  [Proto.UnsupportedProtocol]: tr`This homeserver doesn't offer sign-in with a QR code`,
  [Proto.UserCancelled]: tr`The other device cancelled`,
};
export function qrErrorText(e: unknown): string {
  const code = (e as { code?: RendezvousFailureReason }).code;
  return (code && MESSAGES[code]) || (e instanceof Error && !code ? e.message : tr`The devices couldn't connect. Start again.`);
}

interface Scanned {
  flow: MSC4108SignInWithQR;
  serverName?: string;
}
async function openScanned(bytes: Uint8Array, client: MatrixClient | undefined, fail: (r: RendezvousFailureReason) => void, signal: AbortSignal): Promise<Scanned> {
  const wasm = await import("@matrix-org/matrix-sdk-crypto-wasm");
  await wasm.initAsync();
  let url: string | undefined;
  let serverName: string | undefined;
  let publicKey: InstanceType<typeof wasm.QrCodeData>["publicKey"];
  let intent: number;
  try {
    const code = wasm.QrCodeData.fromBytes(bytes);
    ({ publicKey, mode: intent } = code);
    url = code.intentData.msc4108?.rendezvousUrl;
    serverName = code.intentData.msc4108?.serverName ?? undefined;
  } catch {
    throw new Error(tr`That isn't a sign-in code. Open Devices on the other device and choose Link a device.`);
  }
  if (!url || !(new URL(url).protocol === "https:" || ["localhost", "127.0.0.1"].includes(new URL(url).hostname))) throw new Error(tr`That code comes from an app Kite can't connect to`);
  // Two new devices, or two signed-in ones, have nothing to give each other.
  if (client && intent !== wasm.QrCodeIntent.Login) throw Object.assign(new Error(), { code: Client.OtherDeviceAlreadySignedIn });
  if (!client && intent !== wasm.QrCodeIntent.Reciprocate) throw Object.assign(new Error(), { code: Client.OtherDeviceNotSignedIn });
  const session = new MSC4108RendezvousSession({ url, onFailure: fail });
  const flow = new MSC4108SignInWithQR(new MSC4108SecureChannel(session, publicKey, fail), true, client, fail);
  signal.addEventListener("abort", () => void flow.cancel(Proto.UserCancelled).catch(() => undefined));
  return { flow, serverName };
}

/** Runs a flow, and rejects as soon as the other side or the server ends it. */
async function guarded(signal: AbortSignal, run: (fail: (r: RendezvousFailureReason) => void, use: (f: MSC4108SignInWithQR) => void) => Promise<void>): Promise<void> {
  let flow: MSC4108SignInWithQR | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
      run((reason) => reject(Object.assign(new Error(reason), { code: reason })), (f) => (flow = f)).then(resolve, reject);
    });
  } catch (e) {
    // Closes the channel, so the other device stops waiting too.
    if (!signal.aborted) void flow?.cancel(Proto.UserCancelled).catch(() => undefined);
    throw e;
  }
}

/** On a signed-in device: lets another device into this account. */
export function linkDevice(client: MatrixClient, scanned: Uint8Array | null, ui: QrUi, signal: AbortSignal): Promise<void> {
  return guarded(signal, async (fail, use) => {
    const metadata = await client.getAuthMetadata();
    const flow = scanned ? (await openScanned(scanned, client, fail, signal)).flow : await linkNewDeviceByGeneratingQR(client, fail, signal);
    use(flow);
    if (!scanned) ui.showCode(flow.code!);
    await flow.negotiateProtocols();
    if (scanned) ui.showCheck(flow.checkCode!);
    else await ui.askCheck(flow.checkCode!);
    const { verificationUri } = await flow.deviceAuthorizationGrant();
    // The other device names this page, so make sure it belongs to our own sign-in service.
    const trusted = [metadata.issuer, metadata.authorization_endpoint, metadata.device_authorization_endpoint].flatMap((u) => (u ? [new URL(u).origin] : []));
    if (!verificationUri || !trusted.includes(new URL(verificationUri).origin)) {
      await flow.declineLoginOnExistingDevice();
      throw Object.assign(new Error(), { code: Client.InsecureChannelDetected });
    }
    await ui.askApproval(verificationUri);
    ui.waiting();
    await flow.shareSecrets();
  });
}

/** On a new device: stores a session for the account that the other device is signed in to. */
export function signInWithQr(start: { scanned: Uint8Array } | { baseUrl: string }, ui: QrUi, signal: AbortSignal): Promise<void> {
  return guarded(signal, async (fail, use) => {
    let flow: MSC4108SignInWithQR;
    let serverName: string | undefined;
    if ("scanned" in start) {
      ({ flow, serverName } = await openScanned(start.scanned, undefined, fail, signal));
    } else {
      const probe = createClient({ baseUrl: start.baseUrl });
      if (!(await probe.doesServerSupportUnstableFeature("org.matrix.msc4108"))) throw Object.assign(new Error(), { code: Client.HomeserverLacksSupport });
      flow = await signInByGeneratingQR(probe, fail, signal);
      ui.showCode(flow.code!);
    }
    use(flow);
    serverName = (await flow.negotiateProtocols()).serverName ?? serverName;
    if (!serverName) throw Object.assign(new Error(), { code: Client.InvalidCode });
    if ("scanned" in start) ui.showCheck(flow.checkCode!);
    else await ui.askCheck(flow.checkCode!);

    const server = await discoverServer(serverName);
    if (!server.oauth?.grant_types_supported.includes(OAuthGrantType.DeviceAuthorization)) throw Object.assign(new Error(), { code: Client.HomeserverLacksSupport });
    const clientId = await registerApp(server.oauth, [OAuthGrantType.DeviceAuthorization]);
    const deviceId = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => String.fromCharCode(65 + (b % 26))).join("");
    const { userCode } = await flow.deviceAuthorizationGrant({ metadata: server.oauth, clientId, deviceId });
    ui.waitForApproval(userCode);
    const tokens = await flow.completeLoginOnNewDevice({ clientId });
    if (!tokens) throw new Error(tr`The sign-in wasn't approved`);
    ui.waiting();
    const who = await createClient({ baseUrl: server.baseUrl, accessToken: tokens.access_token }).whoami();
    // Without the secrets the user is still signed in, and can verify this device another way.
    const { secrets } = await flow.shareSecrets().catch(() => ({ secrets: undefined }));
    await saveSession(
      { userId: who.user_id, deviceId: who.device_id ?? deviceId, baseUrl: server.baseUrl, oauthClientId: clientId },
      { accessToken: tokens.access_token, refreshToken: tokens.refresh_token },
    );
    if (secrets) keepSecretsBundle(who.user_id, secrets);
    await flow.close().catch(() => undefined);
  });
}
