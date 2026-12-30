import { tr } from "@/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ask, isTaken, keepsOthers, LENGTH, setCode, useCodes, useLock, useTries, type Answer, type Kind, type Slot } from "@/lock";
import { haptic, isTouch } from "@/platform";
import { useEvent } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { Button, Field } from "@/ui/kit";
import { anchorOf, errorText, openMenu } from "@/ui/store";
import { enter } from "./enter";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

/** Own keys on a phone: iOS wouldn't bring up its keyboard by itself, and these are there at once. */
function Keypad({ onKey, onDelete, extra, disabled }: { onKey: (digit: string) => void; onDelete: () => void; extra?: ReactNode; disabled: boolean }) {
  /** On touch, not on release, so that fast typing loses nothing. A click without a finger comes from a keyboard. */
  const on = (run: () => void) => ({
    disabled,
    onPointerDown: () => (haptic("light"), run()),
    onClick: (e: React.MouseEvent) => e.detail === 0 && run(),
  });
  const key = (d: string) => <button key={d} type="button" {...on(() => onKey(d))}>{d}</button>;
  return (
    <div className="keypad" role="group" aria-label={tr`Digits`}>
      {KEYS.map(key)}
      <span>{extra}</span>
      {key("0")}
      <button type="button" className="key-delete" aria-label={tr`Delete`} {...on(onDelete)}><Icon name="backspace" size={28} /></button>
    </div>
  );
}

/** Seconds until someone may try again, counted down. */
function useWait(): number {
  const until = useTries((s) => s.until);
  const [, again] = useState(0);
  const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
  useEffect(() => {
    if (!left) return;
    const t = setTimeout(() => again((n) => n + 1), 1000);
    return () => clearTimeout(t);
  });
  return left;
}
const span = (s: number) => (s < 60 ? `${s} s` : s < 3600 ? tr`${Math.floor(s / 60)} min ${s % 60} s` : tr`1 hour`);

/** Dots for a code of digits, which goes by itself with the last one. A field for any other. `onCode` says what was wrong. */
export function CodeEntry({ label, kind, button = tr`Continue`, asks, extra, onCode }: { label: string; kind: Kind; button?: string; /** Someone could be guessing. */ asks?: boolean; extra?: ReactNode; onCode: (code: string) => Promise<string | void> }) {
  const length = LENGTH[kind];
  const [code, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; n: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const left = useWait();
  const wait = asks ? left : 0;
  const off = busy || wait > 0;
  useEffect(() => setText(""), [kind, label]);

  const submit = async (value: string) => {
    if (off) return;
    setBusy(true);
    const wrong = await onCode(value).catch(errorText);
    setBusy(false);
    setText("");
    setError(wrong ? { text: wrong, n: Date.now() } : null);
    if (wrong) haptic("error");
  };
  const type = useEvent((value: string) => {
    if (off) return;
    const next = length ? value.replace(/\D/g, "").slice(0, length) : value;
    setText(next);
    if (next) setError(null);
    if (length && next.length === length) void submit(next);
  });
  useEffect(() => {
    // Someone who clicked beside it can go on typing.
    const onKey = (e: KeyboardEvent) => void (length && !(e.target instanceof HTMLInputElement) && /^(\d|Backspace)$/.test(e.key) && !e.metaKey && !e.ctrlKey && input.current?.focus());
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [length]);

  const says = wait ? tr`Too many attempts. Try again in ${span(wait)}.` : error?.text;
  if (!length) {
    return (
      <form className="code-text" onSubmit={(e) => (e.preventDefault(), void (code && submit(code)))}>
        <Field ref={input} label={label} type="password" autoComplete="off" inputMode={kind === "old" ? "numeric" : undefined} autoFocus value={code} readOnly={busy} disabled={wait > 0} onChange={(e) => type(e.target.value)} error={says} />
        <Button type="submit" busy={busy} disabled={!code || wait > 0}>{button}</Button>
        {extra}
      </form>
    );
  }
  return (
    <div className="code">
      <div className="code-dots" key={error?.n} data-wrong={!!error || undefined} data-busy={busy || undefined}>
        {Array.from({ length }, (_, i) => <i key={i} data-on={i < code.length || undefined} />)}
        <input ref={input} type="password" inputMode={isTouch ? "none" : "numeric"} autoComplete="off" autoFocus aria-label={label} value={code} readOnly={off} onChange={(e) => type(e.target.value)} />
      </div>
      <p className="code-error" role="alert">{says}</p>
      {isTouch && <Keypad disabled={off} extra={extra} onKey={(d) => type(code + d)} onDelete={() => type(code.slice(0, -1))} />}
      {!isTouch && extra}
    </div>
  );
}

/** Asks for a passcode Kite knows. Those that delete something do it here as well, without another word. */
export function AskCode({ button, extra, onAnswer }: { button?: string; extra?: ReactNode; onAnswer: (a: Extract<Answer, { is: "main" | "own" }>) => Promise<string | void> }) {
  const kind = useLock((s) => s.kind);
  return <CodeEntry asks label={tr`Passcode`} kind={kind} button={button} extra={extra} onCode={async (code) => {
    const answer = await ask(code);
    if (answer.is === "wrong") return tr`Wrong passcode`;
    return answer.is === "wipe" || answer.is === "only" ? enter(answer) : onAnswer(answer);
  }} />;
}

const KINDS: [string, Kind][] = [[tr`6 digits`, "six"], [tr`4 digits`, "four"], [tr`Letters and digits`, "text"]];
/** Asks twice for a new passcode. `text` says what this one does. */
export function NewCode({ slot, account, text, onDone }: { slot: Slot; /** Which one it opens. */ account?: ReactNode; text?: ReactNode; onDone: () => void }) {
  const current = useLock((s) => s.kind);
  const others = useCodes(({ codes }) => !!codes && (Object.keys(codes.own).length > 0 || !!codes.wipe || !!codes.only));
  const [kind, setKind] = useState<Kind>(current === "old" ? "six" : current);
  const [first, setFirst] = useState<string | null>(null);
  const onCode = async (code: string): Promise<string | void> => {
    if (first === null) {
      if (code.length < 4) return tr`Use at least 4 characters`;
      if (await isTaken(slot, code, kind)) return tr`Kite already uses this passcode for something else`;
      return setFirst(code);
    }
    setFirst(null);
    if (code !== first) return tr`The passcodes don't match. Start again.`;
    await setCode(slot, code, kind);
    onDone();
  };
  return (
    <div className="code-page">
      {account}
      <h3>{first === null ? tr`Choose a passcode` : tr`Enter it again`}</h3>
      {text && first === null && <p>{text}</p>}
      {others && !keepsOthers(kind) && <p>{tr`Your other passcodes go, because all of them have to look the same.`}</p>}
      <CodeEntry label={first === null ? tr`New passcode` : tr`Repeat passcode`} kind={kind} button={first === null ? tr`Continue` : tr`Save`} onCode={onCode} />
      {/* Keeps its place, or the keys would move under the finger. */}
      {slot.for === "main" && <Button variant="plain" style={first === null ? undefined : { visibility: "hidden" }} onClick={(e) => openMenu(KINDS.map(([label, k]) => ({ label, checked: k === kind, onSelect: () => setKind(k) })), anchorOf(e))}>{tr`Passcode options`}</Button>}
    </div>
  );
}
