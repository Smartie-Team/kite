import { useEffect, useRef, useState } from "react";
import { biometrics, haptic } from "@/platform";
import { hashPasscode, useLock } from "@/settings";
import { signOut, useClientStore } from "@/matrix/client";
import { activeAccount, listAccounts } from "@/matrix/session";
import { useLocked } from "@/shortcuts";
import { confirmDialog } from "@/ui/confirm";
import { Button, Field } from "@/ui/kit";
import { KiteMark } from "./KiteMark";

export function LockScreen() {
  const lock = useLock();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [waitUntil, setWaitUntil] = useState(0);
  const others = listAccounts().some((a) => !a.ended && a.userId !== activeAccount()?.userId);
  const tries = useRef(0);
  const unlock = () => useLocked.setState({ locked: false });
  const tryBiometrics = async () => (await biometrics.authenticate()) && unlock();
  useEffect(() => {
    if (lock.biometrics) void tryBiometrics();
  }, []);
  useEffect(() => {
    if (!waitUntil) return;
    const t = setTimeout(() => (setWaitUntil(0), setError(null)), waitUntil - Date.now());
    return () => clearTimeout(t);
  }, [waitUntil]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (waitUntil) return;
    if ((await hashPasscode(code, lock.salt)) === lock.hash) return unlock();
    haptic("error");
    setCode("");
    tries.current++;
    if (tries.current >= 5) {
      const seconds = 30 * 2 ** (tries.current - 5);
      setWaitUntil(Date.now() + seconds * 1000);
      setError(`Too many attempts. Try again in ${seconds} seconds.`);
    } else setError("Wrong passcode");
  };
  return (
    <div className="auth lock" data-tauri-drag-region>
      <main className="auth-card">
        <KiteMark size={80} />
        <h1>Enter your passcode</h1>
        <form onSubmit={(e) => void submit(e)}>
          <Field label="Passcode" type="password" inputMode="numeric" autoComplete="off" autoFocus value={code} disabled={!!waitUntil} onChange={(e) => setCode(e.target.value)} error={error} />
          <Button type="submit" disabled={!code || !!waitUntil}>Unlock</Button>
          {lock.biometrics && <Button variant="plain" onClick={() => void tryBiometrics()}>Use Face ID or Touch ID</Button>}
        </form>
        <Button variant="plain" onClick={() => confirmDialog({
          title: "Forgot your passcode?", text: `You can sign out to remove it. Messages on this device are deleted, and you'll need your recovery key to read encrypted history again.${others ? " Kite stays locked until you've signed out of all your accounts." : ""}`, confirm: "Sign out", danger: true,
          onConfirm: async () => {
            const account = activeAccount();
            if (!account || !useClientStore.getState().client) throw new Error("Wait until the app has finished loading");
            // The next account would open without it.
            if (!others) useLock.setState({ hash: null, salt: "", biometrics: false });
            await signOut(account);
          },
        })}>Forgot passcode?</Button>
      </main>
    </div>
  );
}
