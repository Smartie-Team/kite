import { tr } from "@/i18n";
import { trx } from "@/ui/trx";
import { useEffect, useRef, useState } from "react";
import { APP_NAME, DEFAULT_HOMESERVER, SUGGESTED_HOMESERVERS } from "@/config";
import { authErrorMessage, discoverServer, loginWithPassword, register, startBrowserLogin, type RegistrationNeeds, type ServerInfo } from "@/matrix/auth";
import { useClientStore } from "@/matrix/client";
import { activeAccount, listAccounts, removeKept } from "@/matrix/session";
import { openExternal } from "@/platform";
import { isAddingAccount, startActiveAccount, stopAddingAccount } from "@/boot";
import { useDebounced } from "@/ui/hooks";
import { confirmDialog } from "@/ui/confirm";
import { Icon } from "@/ui/Icon";
import { Button, Field, IconButton, Spinner } from "@/ui/kit";
import { openModal } from "@/ui/store";
import { KiteMark } from "./KiteMark";
import { QrLoginDialog } from "./QrLogin";

type Step = "welcome" | "login" | "register";

export function AuthScreen() {
  const [step, setStep] = useState<Step>("welcome");
  const endedByServer = useClientStore((s) => s.signedOutByServer);
  const adding = listAccounts().some((a) => !a.ended);
  const kept = !isAddingAccount() && activeAccount()?.ended ? activeAccount() : undefined;
  return (
    <div className="auth" data-tauri-drag-region>
      {(step !== "welcome" || adding) && (
        <IconButton className="auth-back" icon="back" size={28} label={tr`Back`} onClick={() => (step === "welcome" ? stopAddingAccount() : setStep("welcome"))} />
      )}
      {step === "welcome" ? (
        <main className="auth-card welcome">
          <KiteMark size={112} />
          <h1>{APP_NAME}</h1>
          <p>{tr`Fast, private messaging on the open Matrix network. Your chats sync between iPhone, Mac and web.`}</p>
          {kept ? <p className="notice" role="alert">{tr`Your server ended the session of ${kept.userId}. Sign in again to continue. Your messages and their keys are still on this device.`}</p>
            : endedByServer && <p className="notice" role="alert">{tr`Your server signed this device out, so Kite deleted its messages and keys. Sign in again to continue.`}</p>}
          <Button onClick={() => setStep("login")}>{tr`Sign in`}</Button>
          {kept ? <Button variant="plain" onClick={() => confirmDialog({ title: tr`Remove this account?`, text: tr`Its messages and keys are deleted from this device. You'll need your recovery key to read encrypted history again.`, confirm: tr`Remove`, danger: true, onConfirm: async () => (await removeKept(kept), location.reload()) })}>{tr`Remove this account from the device`}</Button>
            : <Button variant="plain" onClick={() => setStep("register")}>{tr`Create an account`}</Button>}
        </main>
      ) : <ServerForm key={step} mode={step} switchTo={setStep} />}
    </div>
  );
}

function useServer(input: string) {
  const domain = useDebounced(input.trim(), 500);
  const [state, setState] = useState<{ server: ServerInfo | null; error: string | null; loading: boolean }>({ server: null, error: null, loading: true });
  useEffect(() => {
    let live = true;
    setState({ server: null, error: null, loading: true });
    if (!domain) return setState({ server: null, error: null, loading: false });
    discoverServer(domain).then(
      (server) => live && setState({ server, error: null, loading: false }),
      (e: Error) => live && setState({ server: null, error: e.message, loading: false }),
    );
    return () => {
      live = false;
    };
  }, [domain]);
  return { ...state, loading: state.loading || domain !== input.trim() };
}

function ServerForm({ mode, switchTo }: { mode: "login" | "register"; switchTo: (s: Step) => void }) {
  const [address, setAddress] = useState(() => (!isAddingAccount() && activeAccount()?.ended ? activeAccount()!.userId.replace(/^[^:]*:/, "") : DEFAULT_HOMESERVER));
  const { server, error: serverError, loading } = useServer(address);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [needs, setNeeds] = useState<RegistrationNeeds | null>(null);
  const [token, setToken] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const isLogin = mode === "login";

  // "@me:example.org" already names the server.
  const onUser = (v: string) => {
    setUser(v);
    const m = /^@[^:\s]+:([^\s]+\.[^\s]{2,}|localhost)$/.exec(v.trim());
    if (m) setAddress(m[1]!);
  };
  const guard = async (run: () => Promise<boolean | void>) => {
    setBusy(true);
    setError(null);
    try {
      if ((await run()) !== false) await startActiveAccount();
    } catch (e) {
      setError(authErrorMessage(e));
      if (isLogin) passwordRef.current?.select();
    }
    setBusy(false);
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!server) return;
    if (isLogin) return void guard(() => loginWithPassword(server, user, password));
    if (password.length < 8) return setError(tr`Use at least 8 characters for the password`);
    if (password !== confirm) return setError(tr`The passwords don't match`);
    void guard(async () => {
      const res = await register(server, user, password, { token: token.trim() || undefined, acceptedTerms: accepted });
      if (res === "done") return;
      setNeeds(res);
      return false;
    });
  };
  const browser = (idpId?: string) => void guard(() => startBrowserLogin(server!, { idpId, signUp: !isLogin }));
  const viaBrowser = server && (server.oauth || (!server.password && server.sso));
  const providers = !server?.oauth && isLogin ? (server?.sso?.identity_providers ?? []) : [];

  return (
    <main className="auth-card">
      <KiteMark size={64} />
      <h1>{isLogin ? tr`Sign in` : tr`Create an account`}</h1>
      <form onSubmit={submit}>
        <Field label={tr`Homeserver`} onFocus={(e) => e.target.select()} value={address} onChange={(e) => setAddress(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="url" error={serverError}
          hint={isLogin ? tr`The part of your address after the colon` : tr`The server that will host your account`} />
        {/* Not a <datalist>: on iOS its popup swallows everything typed into the field. */}
        <div className="server-chips">{SUGGESTED_HOMESERVERS.filter((s) => s !== address.trim()).map((s) => <button key={s} type="button" onClick={() => setAddress(s)}>{s}</button>)}</div>
        {loading && <div className="center"><Spinner size={22} /></div>}
        {!loading && viaBrowser && (
          <>
            <p className="muted center">{isLogin ? tr`${server.domain} signs you in on its own page.` : tr`${server.domain} creates accounts on its own page.`}</p>
            <Button busy={busy} onClick={() => browser()}>{isLogin ? tr`Continue` : tr`Continue to sign up`}</Button>
          </>
        )}
        {!loading && server && !viaBrowser && (!isLogin || server.password) && (
          <>
            <Field label={isLogin ? tr`Username, email or Matrix ID` : tr`Username`} name="username" autoComplete="username" value={user} onChange={(e) => onUser(e.target.value)} autoFocus autoCapitalize="none" autoCorrect="off" spellCheck={false}
              hint={!isLogin && user ? tr`You'll be @${user.trim().toLowerCase()}:${server.domain}` : undefined} />
            <div className="password-field">
              <Field ref={passwordRef} label={tr`Password`} name="password" type={show ? "text" : "password"} autoComplete={isLogin ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} />
              <IconButton icon={show ? "eye-off" : "eye"} label={show ? tr`Hide password` : tr`Show password`} size={20} onClick={() => setShow(!show)} />
            </div>
            {!isLogin && <Field label={tr`Repeat password`} type={show ? "text" : "password"} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
            {needs?.token && <Field label={tr`Registration token`} value={token} onChange={(e) => setToken(e.target.value)} hint={tr`This server only accepts people with a token`} autoFocus />}
            {!!needs?.terms.length && (
              <label className="dialog-check"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} /><span>{tr`I accept`} {needs.terms.map((t, i) => <span key={t.url}>{i > 0 && tr` and `}<button type="button" className="link" onClick={() => void openExternal(t.url)}>{t.name}</button></span>)}</span></label>
            )}
            {needs?.fallbackUrl && <p className="notice">{trx`${server.domain} needs a captcha or email check that only its web page can do. ${<button type="button" className="link" onClick={() => void openExternal(needs.fallbackUrl!)}>{tr`Open the page`}</button>}, or pick another server.`}</p>}
            <Button type="submit" busy={busy} disabled={!user.trim() || !password || (!!needs?.terms.length && !accepted)}>{isLogin ? tr`Sign in` : tr`Create account`}</Button>
          </>
        )}
        {!loading && providers.length > 0 && server?.password && <div className="or"><span>{tr`or`}</span></div>}
        {!loading && providers.map((p) => <Button key={p.id} variant="tinted" disabled={busy} onClick={() => browser(p.id)}>{tr`Continue with ${p.name}`}</Button>)}
        {isLogin && !loading && <Button variant="plain" disabled={busy} onClick={() => openModal(<QrLoginDialog baseUrl={server?.oauth ? server.baseUrl : undefined} onDone={() => void startActiveAccount()} />)}><Icon name="qr" size={18} />{tr`Sign in with a QR code`}</Button>}
        {error && <p className="error-text center" role="alert">{error}</p>}
      </form>
      <p className="muted center">{isLogin ? tr`New to Matrix?` : tr`Have an account?`} <button type="button" className="link" onClick={() => switchTo(isLogin ? "register" : "login")}>{isLogin ? tr`Create an account` : tr`Sign in`}</button></p>
      {isLogin && <p className="muted center small"><Icon name="lock" size={13} /> {tr`Your password goes only to your homeserver.`}</p>}
    </main>
  );
}
