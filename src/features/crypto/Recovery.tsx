import { CancelledError } from "@/cancelled";
import { tr } from "@/i18n";
import { trx } from "@/ui/trx";
import { useEffect, useState } from "react";
import { getClient, signOut, useClient } from "@/matrix/client";
import { createMissingRecoveryKey, forgetNewKey, lostWithDevice, recoverWithKey, resetEncryption, setUpEncryption, startSelfVerification, useCryptoStore } from "@/matrix/crypto";
import { usePasswordPrompt } from "@/matrix/uia";
import { copyText, isNative, saveFile } from "@/platform";
import { APP_NAME } from "@/config";
import { confirmDialog } from "@/ui/confirm";
import { Icon } from "@/ui/Icon";
import { Button, Dialog, Field } from "@/ui/kit";
import { attempt, closeModal, errorText, openModal, toast } from "@/ui/store";
import { plural } from "@/ui/time";

/** Shown after a recovery key is made, until someone says they have saved it. */
export function RecoveryKeyHost() {
  const key = useCryptoStore((s) => s.newRecoveryKey);
  const [saved, setSaved] = useState(false);
  if (!key) return null;
  const done = () => (setSaved(false), attempt(() => forgetNewKey(getClient().getSafeUserId())));
  return (
    <Dialog title={tr`Save your recovery key`} locked actions={<Button disabled={!saved} onClick={done}>{tr`Done`}</Button>}>
      <p className="dialog-text">{tr`If you lose all your devices, this key is the only way to read your encrypted messages again. Keep it in a password manager. Nobody can reset it for you.`}</p>
      <output className="recovery-key">{key}</output>
      <div className="button-row">
        <Button variant="tinted" onClick={() => attempt(() => copyText(key), tr`Copied`)}><Icon name="copy" size={18} />{tr`Copy`}</Button>
        <Button variant="tinted" onClick={() => attempt(async () => (await saveFile(new Blob([`${APP_NAME} recovery key for ${getClient().getUserId()}\n\n${key}\n`], { type: "text/plain" }), "recovery-key.txt")) && isNative && setSaved(true))}><Icon name="download" size={18} />{tr`Save file`}</Button>
      </div>
      <label className="dialog-check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> {tr`I've saved it somewhere safe`}</label>
    </Dialog>
  );
}

export function PasswordPromptHost() {
  const prompt = usePasswordPrompt((s) => s.prompt);
  const [password, setPassword] = useState("");
  if (!prompt) return null;
  const finish = (ok: boolean) => {
    const value = password;
    setPassword("");
    if (ok) prompt.resolve(value);
    else prompt.reject(new CancelledError());
  };
  return (
    <Dialog title={tr`Confirm it's you`} onClose={() => finish(false)}>
      <form onSubmit={(e) => (e.preventDefault(), finish(true))}>
        <p className="dialog-text">{prompt.message}</p>
        <Field label={tr`Password`} type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        <div className="dialog-actions"><Button variant="plain" onClick={() => finish(false)}>{tr`Cancel`}</Button><Button type="submit" disabled={!password}>{tr`Continue`}</Button></div>
      </form>
    </Dialog>
  );
}

export function RecoverDialog() {
  const client = useClient();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { restored, total } = await recoverWithKey(client, key);
      closeModal();
      toast(!total ? tr`This device is now trusted. There's no message backup to restore.` : restored < total ? tr`Restored ${restored.toLocaleString()} of ${plural(total, "message key")}. The rest couldn't be read.` : tr`Restored ${plural(restored, "message key")}`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title={tr`Enter your recovery key`}>
      <form onSubmit={(e) => void submit(e)}>
        <p className="dialog-text">{tr`Paste the key or passphrase you saved when you set up encryption.`}</p>
        <Field label={tr`Recovery key`} value={key} onChange={(e) => setKey(e.target.value)} autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} error={error} />
        <div className="dialog-actions"><Button variant="plain" onClick={closeModal}>{tr`Cancel`}</Button><Button type="submit" busy={busy} disabled={!key.trim()}>{tr`Unlock history`}</Button></div>
      </form>
    </Dialog>
  );
}

type Lost = Awaited<ReturnType<typeof lostWithDevice>>;
/** What signing out would cost, found out while the dialog is open. */
export function confirmSignOut(before?: () => Promise<unknown>, intro?: string): void {
  const client = getClient();
  const check = lostWithDevice(client).catch(() => null);
  let told = false;
  void check.then((cost) => (cost?.recovery && !cost.left ? (told = true) : setTimeout(() => (told = true), 600)));
  confirmDialog({
    title: tr`Sign out?`,
    text: <>{intro && <p>{intro}</p>}<Cost check={check} /></>,
    confirm: tr`Sign out`,
    danger: true,
    onConfirm: async () => {
      await check;
      // The dialog has just changed its mind. Nobody has read that yet.
      if (!told) throw new Error(tr`Read the text above, then tap Sign out again.`);
      await before?.().catch(() => undefined);
      await signOut();
    },
  });
}
function Cost({ check }: { check: Promise<Lost | null> }) {
  const [cost, setCost] = useState<Lost | null | undefined>();
  useEffect(() => void check.then(setCost), []);
  if (cost === undefined) return <p>{tr`Checking that your message keys are backed up…`}</p>;
  if (!cost) return <p>{trx`${<b>{tr`Kite can't reach your server`}</b>}, so it can't tell whether your encrypted messages are backed up. If this is your only device, you may lose them for good.`}</p>;
  if (!cost.recovery) return <p><b>{tr`You have no recovery key.`}</b> {tr`If this is your only device, you'll lose your encrypted messages for good. Set one up in Settings, Encryption first.`}</p>;
  if (cost.left) return <p><b>{cost.left === 1 ? tr`1 message key isn't in your backup yet.` : tr`${plural(cost.left, "message key")} aren't in your backup yet.`}</b> {tr`If you sign out now and no other device has what's missing, you can't read those messages again. Wait a little and try once more.`}</p>;
  return <p>{tr`Your chats stay on the server. You'll need your recovery key or another device to read encrypted messages when you come back.`}</p>;
}

export const confirmReset = () => confirmDialog({
  title: tr`Reset encryption?`,
  text: tr`Do this only if you've lost your recovery key and every other device. Encrypted messages that aren't on this device can't be read again, and your contacts will see that your identity changed.`,
  confirm: tr`Reset`,
  danger: true,
  onConfirm: () => resetEncryption(getClient()),
});

/** Prompts for whatever is missing before encrypted chats work fully. */
export function CryptoBanner() {
  const client = useClient();
  const status = useCryptoStore((s) => s.status);
  const making = useCryptoStore((s) => s.making);
  if (making || status === "unknown" || status === "ready") return null;
  const verify = () => openModal(
    <Dialog title={tr`Verify this device`} actions={<Button variant="plain" onClick={closeModal}>{tr`Later`}</Button>}>
      <p className="dialog-text">{tr`Confirm this sign-in is yours to read your encrypted history here.`}</p>
      <div className="stack">
        <Button onClick={() => (closeModal(), attempt(() => startSelfVerification(client)))}><Icon name="laptop" size={18} />{tr`Use another device`}</Button>
        <Button variant="tinted" onClick={() => openModal(<RecoverDialog />)}><Icon name="key" size={18} />{tr`Use recovery key`}</Button>
        <Button variant="plain" onClick={confirmReset}>{tr`I've lost both`}</Button>
      </div>
    </Dialog>,
  );
  const [title, text, run] =
    status === "verify" ? ([tr`Verify this device`, tr`To read your encrypted history`, verify] as const)
    : status === "setup" ? ([tr`Finish setting up encryption`, tr`So only you can read your chats`, () => attempt(() => setUpEncryption(client))] as const)
    : status === "history" ? ([tr`Unlock your older messages`, tr`With your recovery key`, () => openModal(<RecoverDialog />)] as const)
    : ([tr`Save a recovery key`, tr`So you can't lose your messages`, () => attempt(() => createMissingRecoveryKey(client))] as const);
  return <button type="button" className="banner" onClick={run}><Icon name="shield" size={26} /><span><b>{title}</b><small>{text}</small></span><Icon name="right" size={18} /></button>;
}
