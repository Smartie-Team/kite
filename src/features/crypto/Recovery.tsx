import { useState } from "react";
import { getClient, useClient } from "@/matrix/client";
import { createMissingRecoveryKey, recoverWithKey, resetEncryption, setUpEncryption, startSelfVerification, useCryptoStore } from "@/matrix/crypto";
import { usePasswordPrompt } from "@/matrix/uia";
import { copyText, saveFile } from "@/platform";
import { APP_NAME } from "@/config";
import { confirmDialog } from "@/ui/confirm";
import { Icon } from "@/ui/Icon";
import { Button, Dialog, Field } from "@/ui/kit";
import { attempt, closeModal, errorText, openModal, toast } from "@/ui/store";
import { plural } from "@/ui/time";

/** Shown once, right after a recovery key is made. */
export function RecoveryKeyHost() {
  const key = useCryptoStore((s) => s.newRecoveryKey);
  const [saved, setSaved] = useState(false);
  if (!key) return null;
  const done = () => (setSaved(false), useCryptoStore.setState({ newRecoveryKey: null }));
  return (
    <Dialog title="Save your recovery key" locked actions={<Button disabled={!saved} onClick={done}>Done</Button>}>
      <p className="dialog-text">If you lose all your devices, this key is the only way to read your encrypted messages again. Keep it in a password manager. Nobody can reset it for you.</p>
      <output className="recovery-key">{key}</output>
      <div className="button-row">
        <Button variant="tinted" onClick={() => attempt(async () => (await copyText(key), setSaved(true)), "Copied")}><Icon name="copy" size={18} />Copy</Button>
        <Button variant="tinted" onClick={() => attempt(async () => (await saveFile(new Blob([`${APP_NAME} recovery key for ${getClient().getUserId()}\n\n${key}\n`], { type: "text/plain" }), "recovery-key.txt"), setSaved(true)))}><Icon name="download" size={18} />Save file</Button>
      </div>
      <label className="dialog-check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I've saved it somewhere safe</label>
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
    else prompt.reject(new Error("Cancelled"));
  };
  return (
    <Dialog title="Confirm it's you" onClose={() => finish(false)}>
      <form onSubmit={(e) => (e.preventDefault(), finish(true))}>
        <p className="dialog-text">{prompt.message}</p>
        <Field label="Password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        <div className="dialog-actions"><Button variant="plain" onClick={() => finish(false)}>Cancel</Button><Button type="submit" disabled={!password}>Continue</Button></div>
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
      const { restored } = await recoverWithKey(client, key);
      closeModal();
      toast(restored ? `Restored keys for ${plural(restored, "conversation")}` : "This device is now trusted");
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title="Enter your recovery key">
      <form onSubmit={(e) => void submit(e)}>
        <p className="dialog-text">Paste the key or passphrase you saved when you set up encryption.</p>
        <Field label="Recovery key" value={key} onChange={(e) => setKey(e.target.value)} autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} error={error} />
        <div className="dialog-actions"><Button variant="plain" onClick={closeModal}>Cancel</Button><Button type="submit" busy={busy} disabled={!key.trim()}>Unlock history</Button></div>
      </form>
    </Dialog>
  );
}

export const confirmReset = () => confirmDialog({
  title: "Reset encryption?",
  text: "Do this only if you've lost your recovery key and every other device. Encrypted messages that aren't on this device can't be read again, and your contacts will see that your identity changed.",
  confirm: "Reset",
  danger: true,
  onConfirm: () => resetEncryption(getClient()),
});

/** Prompts for whatever is missing before encrypted chats work fully. */
export function CryptoBanner() {
  const client = useClient();
  const status = useCryptoStore((s) => s.status);
  if (status === "unknown" || status === "ready") return null;
  const verify = () => openModal(
    <Dialog title="Verify this device" actions={<Button variant="plain" onClick={closeModal}>Later</Button>}>
      <p className="dialog-text">Confirm this sign-in is yours to read your encrypted history here.</p>
      <div className="stack">
        <Button onClick={() => (closeModal(), attempt(() => startSelfVerification(client)))}><Icon name="laptop" size={18} />Use another device</Button>
        <Button variant="tinted" onClick={() => openModal(<RecoverDialog />)}><Icon name="key" size={18} />Use recovery key</Button>
        <Button variant="plain" onClick={confirmReset}>I've lost both</Button>
      </div>
    </Dialog>,
  );
  const [title, text, run] =
    status === "verify" ? (["Verify this device", "To read your encrypted history", verify] as const)
    : status === "setup" ? (["Finish setting up encryption", "So only you can read your chats", () => attempt(() => setUpEncryption(client))] as const)
    : (["Save a recovery key", "So you can't lose your messages", () => attempt(() => createMissingRecoveryKey(client))] as const);
  return <button type="button" className="banner" onClick={run}><Icon name="shield" size={26} /><span><b>{title}</b><small>{text}</small></span><Icon name="right" size={18} /></button>;
}
