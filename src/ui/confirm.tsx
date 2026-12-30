import { tr } from "@/i18n";
import { useState, type ReactNode } from "react";
import { Button, Dialog, Field } from "./kit";
import { nativeAlert } from "@/platform";
import { attempt, closeModal, errorText, openModal, toast } from "./store";

interface ConfirmOptions {
  title: string;
  text?: ReactNode;
  confirm: string;
  danger?: boolean;
  /** Extra checkbox, e.g. "Also delete for everyone". */
  option?: { label: string; initial?: boolean };
  onConfirm: (option: boolean) => Promise<unknown> | void;
}
function Confirm({ o }: { o: ConfirmOptions }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opt, setOpt] = useState(o.option?.initial ?? false);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await o.onConfirm(opt);
      closeModal();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog alert title={o.title} actions={<><Button variant="plain" onClick={closeModal}>{tr`Cancel`}</Button><Button variant={o.danger ? "danger" : "primary"} busy={busy} onClick={() => void run()}>{o.confirm}</Button></>}>
      {o.text && <div className="dialog-text">{o.text}</div>}
      {o.option && <label className="dialog-check"><input type="checkbox" checked={opt} onChange={(e) => setOpt(e.target.checked)} /> {o.option.label}</label>}
      {error && <p className="error-text" role="alert">{error}</p>}
    </Dialog>
  );
}
export function confirmDialog(o: ConfirmOptions): void {
  // The system's alert has no room for a checkbox or styled text.
  if (!nativeAlert || o.option || (o.text !== undefined && typeof o.text !== "string")) return openModal(<Confirm o={o} />);
  void nativeAlert.confirm({ title: o.title, text: o.text, confirm: o.confirm, danger: o.danger }).then((ok) => ok && attempt(async () => void (await o.onConfirm(false))));
}

interface PromptOptions {
  title: string;
  label: string;
  text?: ReactNode;
  initial?: string;
  confirm?: string;
  type?: string;
  allowEmpty?: boolean;
  onSubmit: (value: string) => Promise<unknown> | void;
}
function Prompt({ o }: { o: PromptOptions }) {
  const [value, setValue] = useState(o.initial ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await o.onSubmit(value.trim());
      closeModal();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog title={o.title}>
      <form onSubmit={(e) => (e.preventDefault(), void run())}>
        {o.text && <div className="dialog-text">{o.text}</div>}
        <Field label={o.label} type={o.type} value={value} autoFocus onChange={(e) => setValue(e.target.value)} error={error} />
        <div className="dialog-actions">
          <Button variant="plain" onClick={closeModal}>{tr`Cancel`}</Button>
          <Button type="submit" busy={busy} disabled={!o.allowEmpty && !value.trim()}>{o.confirm ?? tr`Save`}</Button>
        </div>
      </form>
    </Dialog>
  );
}
export function promptDialog(o: PromptOptions): void {
  if (!nativeAlert || (o.text !== undefined && typeof o.text !== "string")) return openModal(<Prompt o={o} />);
  const ask = async (initial?: string): Promise<void> => {
    const value = await nativeAlert!.prompt({ title: o.title, text: o.text as string | undefined, label: o.label, initial, confirm: o.confirm ?? tr`Save`, secure: o.type === "password", allowEmpty: o.allowEmpty });
    if (value === null) return;
    try {
      await o.onSubmit(value.trim());
    } catch (e) {
      toast(errorText(e));
      await ask(value);
    }
  };
  void ask(o.initial);
}
