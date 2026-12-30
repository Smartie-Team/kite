import { tr } from "@/i18n";
import { useState } from "react";
import { getClient } from "@/matrix/client";
import { decryptKeyFile, encryptKeyFile } from "@/matrix/keyFile";
import { saveFile } from "@/platform";
import { Button, Dialog, Field } from "@/ui/kit";
import { closeModal, errorText, toast } from "@/ui/store";
import { plural } from "@/ui/time";

function useBusy() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

export function ExportKeysDialog() {
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const { busy, error, setError, run } = useBusy();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pass.length < 8) return setError(tr`Use at least 8 characters`);
    if (pass !== again) return setError(tr`The passphrases don't match`);
    void run(async () => {
      const file = await encryptKeyFile(await getClient().getCrypto()!.exportRoomKeysAsJson(), pass);
      if (await saveFile(new Blob([file], { type: "text/plain" }), "kite-keys.txt")) closeModal();
    });
  };
  return (
    <Dialog title={tr`Export message keys`}>
      <form onSubmit={submit}>
        <p className="dialog-text">{tr`Anyone with this file and its passphrase can read the encrypted messages you can read now. Store them apart.`}</p>
        <Field label={tr`Passphrase`} type="password" autoComplete="new-password" autoFocus value={pass} onChange={(e) => setPass(e.target.value)} />
        <Field label={tr`Repeat passphrase`} type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} error={error} />
        <div className="dialog-actions"><Button variant="plain" onClick={closeModal}>{tr`Cancel`}</Button><Button type="submit" busy={busy} disabled={!pass}>{tr`Export`}</Button></div>
      </form>
    </Dialog>
  );
}

export function ImportKeysDialog() {
  const [file, setFile] = useState<File | null>(null);
  const [pass, setPass] = useState("");
  const { busy, error, run } = useBusy();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const json = await decryptKeyFile(await file!.text(), pass);
      const count = (JSON.parse(json) as unknown[]).length;
      await getClient().getCrypto()!.importRoomKeysAsJson(json);
      closeModal();
      toast(tr`${plural(count, "key")} imported`);
    });
  };
  return (
    <Dialog title={tr`Import message keys`}>
      <form onSubmit={submit}>
        <p className="dialog-text">{tr`Choose a key file exported from Kite, Element or another Matrix app.`}</p>
        <label className="file-field"><input type="file" accept=".txt,text/plain" aria-label={tr`Key file`} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        <Field label={tr`Passphrase`} type="password" autoComplete="off" value={pass} onChange={(e) => setPass(e.target.value)} error={error} />
        <div className="dialog-actions"><Button variant="plain" onClick={closeModal}>{tr`Cancel`}</Button><Button type="submit" busy={busy} disabled={!file || !pass}>{tr`Import`}</Button></div>
      </form>
    </Dialog>
  );
}
