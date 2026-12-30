import { tr } from "@/i18n";
import { useEffect, useState } from "react";
import { cancelModel, checkModel, downloadModel, suggestNames, useModel, type About } from "@/suggest";
import { Button, Dialog, Field } from "@/ui/kit";
import { Icon } from "@/ui/Icon";
import { closeModal, errorText } from "@/ui/store";
import { fileSize } from "@/ui/time";

/** Names a thread, with a hand from the model on this device. `about` is what it can be named after. */
export function ThreadName({ title, initial, about, onSave }: { title: string; initial: string; about: About; onSave: (name: string) => Promise<void> }) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(value.trim());
      closeModal();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog title={title}>
      <form onSubmit={(e) => (e.preventDefault(), void save())}>
        <Field label={tr`Name`} value={value} autoFocus onChange={(e) => setValue(e.target.value)} error={error} />
        <Suggestions about={about} current={initial} value={value} onPick={setValue} />
        <div className="dialog-actions">
          <Button variant="plain" onClick={closeModal}>{tr`Cancel`}</Button>
          <Button type="submit" busy={busy} disabled={!initial && !value.trim()}>{tr`Save`}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function Suggestions({ about, current, value, onPick }: { about: About; current: string; value: string; onPick: (name: string) => void }) {
  const model = useModel((s) => s.state);
  const [asked, setAsked] = useState(false);
  const [working, setWorking] = useState(false);
  const [names, setNames] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const failed = (e: unknown) => setError(errorText(e));
  useEffect(() => void checkModel().catch(failed), []);
  const status = model?.status;

  // Pressing "Suggest" before the model is here asks about the download first, and carries on once it has arrived.
  useEffect(() => {
    if (!asked || status !== "ready") return;
    let live = true;
    setWorking(true);
    setError(null);
    suggestNames(about, current).then((n) => live && setNames(n), (e: unknown) => live && failed(e)).finally(() => live && (setWorking(false), setAsked(false)));
    return () => void (live = false);
  }, [asked, status]);

  if (!model) return error ? <p className="error-text" role="alert">{error}</p> : null;
  // Keeps the keyboard up: a tap here isn't leaving the field.
  const stay = (e: React.MouseEvent) => e.preventDefault();
  const problem = error ?? (status === "absent" ? model.error : null);
  return (
    <div className="suggest" onMouseDown={stay} aria-live="polite">
      {status === "downloading" ? (
        <div className="suggest-line">
          <span>{tr`Downloading the model, ${Math.round(model.progress * 100)}%`}</span>
          <button type="button" className="link-btn" onClick={() => (setAsked(false), void cancelModel().catch(failed))}>{tr`Stop`}</button>
          <progress max={1} value={model.progress} aria-label={tr`Download`} />
          <span>{tr`You can close this. The download goes on.`}</span>
        </div>
      ) : status === "absent" && asked ? (
        <>
          <p>{tr`Gemma 4, a small model by Google, can suggest names. It works on this device, so your messages stay here. It's a big download, so Wi-Fi is best. It comes from Hugging Face, which sees your IP address.`}</p>
          <button type="button" className="suggest-chip" onClick={() => (setError(null), void downloadModel().catch(failed))}><Icon name="download" size={17} />{tr`Download ${fileSize(model.bytes)}`}</button>
        </>
      ) : names?.length ? (
        <div className="suggest-names" role="group" aria-label={tr`Suggested names`}>{names.map((n) => <button key={n} type="button" className="suggest-chip" aria-pressed={n === value} onClick={() => onPick(n)}>{n}</button>)}</div>
      ) : names ? (
        <p>{tr`Nothing good came to mind. A short name of your own works best here.`}</p>
      ) : (
        <button type="button" className="suggest-chip" disabled={working} onClick={() => setAsked(true)}><Icon name="sparkles" size={17} />{working ? tr`Thinking of names…` : tr`Suggest a name`}</button>
      )}
      {problem && <p className="error-text" role="alert">{problem}</p>}
    </div>
  );
}
