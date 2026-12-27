import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Mention } from "@/matrix/format";
import { attachmentFrom, sendAttachments, sendLocation, sendPoll, TOO_FAR, tooFarAhead, type Attachment, type ComposeOptions } from "@/matrix/messages";
import { liftToRun, useContextTrigger } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { Button, Dialog, Field, IconButton, Spinner, ToggleRow } from "@/ui/kit";
import { Sheet, SheetPage } from "@/ui/Sheet";
import { anchorOf, attempt, closeModal, errorText, openMenu, openMenuFrom, toast, type MenuItem } from "@/ui/store";
import { fileSize, plural } from "@/ui/time";
import { currentPosition, isTouch } from "@/platform";
import { startLiveLocation } from "./beacon";
import { AskedMap } from "./content";
import { editable, PhotoEditor } from "../attach/PhotoEditor";

/** The caption with its send button. `count` shows on the button how many go out. Holding the button offers to send later. */
export function CaptionBar({ value, onChange, onSend, onFocus, onLater, count }: { onLater?: () => void; value: string; onChange: (v: string) => void; onSend: () => void; onFocus?: () => void; count?: number }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = field.current!;
    el.style.height = "0";
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [value]);
  const later = useContextTrigger((at) => {
    if (!onLater) return false;
    openMenu([{ label: "Schedule message", icon: "clock", onSelect: onLater }], { x: at.x - 180, y: at.y - 60 });
  });
  return (
    <div className="caption-bar">
      <textarea ref={field} rows={1} dir="auto" aria-label="Caption" placeholder="Add a caption…" value={value} onFocus={onFocus} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !isTouch && !e.nativeEvent.isComposing) (e.preventDefault(), onSend()); }} />
      <button type="button" className="send-btn" aria-label="Send" onMouseDown={(e) => e.preventDefault()} {...later} onTouchEnd={(e) => (later.onTouchEnd(e), liftToRun(e, onSend))} onClick={onSend}><Icon name="send" size={21} />{!!count && <span key={count} className="send-count">{count}</span>}</button>
    </div>
  );
}

export function AttachDialog({ files, asFiles, target, initialCaption, mentions, onSent, schedulable }: { schedulable?: boolean; files: File[]; asFiles?: boolean; target: ComposeOptions; initialCaption: string; mentions: Mention[]; onSent: () => void }) {
  const [items, setItems] = useState<Attachment[]>(() => files.map((f) => attachmentFrom(f, asFiles)));
  const [caption, setCaption] = useState(initialCaption);
  const [plain, setPlain] = useState(!!asFiles);
  const canInline = files.some((f) => attachmentFrom(f).as !== "file");
  useEffect(() => {
    if (!items.length) closeModal();
  }, [items.length]);
  const toggleFiles = (v: boolean) => {
    setPlain(v);
    setItems((s) => s.map((a) => ({ ...attachmentFrom(a.file, v), id: a.id })));
  };
  const [editing, setEditing] = useState<Attachment | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const send = (sendAt?: number) => {
    closeModal();
    onSent();
    void sendAttachments(items, caption, { ...target, mentions, sendAt });
  };
  const visual = items.filter((a) => a.previewUrl);
  const rest = items.filter((a) => !a.previewUrl);
  const noun = items.every((a) => a.as === "photo") ? "photo" : items.every((a) => a.as === "video") ? "video" : "file";
  const drop = (id: string) => setItems((s) => s.filter((x) => x.id !== id));
  const options = (e: React.MouseEvent) => {
    const items: MenuItem[] = [
    { label: "Send as files", icon: "file", checked: plain, onSelect: () => toggleFiles(!plain) },
    ...(visual.length ? [{ label: "Hide with a spoiler", icon: "eye-off", checked: visual.every((a) => a.spoiler), onSelect: () => setItems((s) => { const on = !s.every((a) => a.spoiler || !a.previewUrl); return s.map((a) => (a.previewUrl ? { ...a, spoiler: on } : a)); }) }] : []),
  ];
    if (isTouch) openMenuFrom(e.currentTarget, items);
    else openMenu(items, anchorOf(e));
  };
  return (
    <><Sheet onClose={() => !editing && !scheduling && closeModal()}><SheetPage title={`Send ${plural(items.length, noun)}`} action={canInline && <IconButton icon="more" label="Options" onClick={options} />} foot={
      <CaptionBar value={caption} onChange={setCaption} onSend={() => send()} onLater={schedulable ? () => setScheduling(true) : undefined} />
    }>
      <div className="attach-items">
        {visual.length > 0 && (
          <div className="attach-grid" data-count={Math.min(visual.length, 3)}>
            {visual.map((a) => (
              <div key={a.id} className="attach-tile">
                {a.as === "video" ? <video src={a.previewUrl} muted playsInline preload="metadata" /> : <img src={a.previewUrl} alt={a.file.name} data-spoiler={a.spoiler || undefined} />}
                {visual.length > 1 && <IconButton className="attach-drop" icon="close" size={16} label={`Remove ${a.file.name}`} onClick={() => drop(a.id)} />}
                {a.as === "photo" && editable(a.file.type) && <IconButton className="attach-edit" icon="edit" size={16} label={`Edit ${a.file.name}`} onClick={() => setEditing(a)} />}
              </div>
            ))}
          </div>
        )}
        {rest.map((a) => (
          <div key={a.id} className="file">
            <span className="file-icon"><Icon name={a.as === "audio" ? "music" : "file"} size={22} /></span>
            <span className="file-main"><span className="file-name">{a.file.name}</span><span className="file-size">{fileSize(a.file.size)}</span></span>
            <IconButton icon="trash" size={18} label={`Remove ${a.file.name}`} onClick={() => drop(a.id)} />
          </div>
        ))}
        {plain && canInline && <p className="attach-note">Original quality. Photos keep the place they were taken.</p>}
      </div>
    </SheetPage></Sheet>
    {editing && <PhotoEditor load={() => Promise.resolve(editing.file)} onClose={() => setEditing(null)} onDone={(file) => {
      setItems((s) => s.map((a) => (a.id === editing.id ? { ...attachmentFrom(file), id: a.id, spoiler: a.spoiler } : a)));
      setEditing(null);
    }} />}
    {scheduling && <ScheduleDialog onClose={() => setScheduling(false)} onPick={(at) => Promise.resolve(send(at))} />}
    </>
  );
}

export function PollDialog({ target }: { target: ComposeOptions }) {
  const [question, setQuestion] = useState("");
  const [answers, setAnswers] = useState(["", ""]);
  const [multiple, setMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filled = answers.map((a) => a.trim()).filter(Boolean);
  const set = (i: number, v: string) =>
    setAnswers((s) => {
      const next = s.map((a, j) => (j === i ? v : a));
      if (next.at(-1)?.trim() && next.length < 20) next.push("");
      return next;
    });
  const send = async () => {
    setBusy(true);
    try {
      await sendPoll(target, { question: question.trim(), answers: filled, multiple, anonymous });
      closeModal();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog title="New poll" actions={<><Button variant="plain" onClick={closeModal}>Cancel</Button><Button busy={busy} disabled={!question.trim() || filled.length < 2} onClick={() => void send()}>Create</Button></>}>
      <Field label="Question" value={question} maxLength={300} autoFocus onChange={(e) => setQuestion(e.target.value)} />
      {answers.map((a, i) => <Field key={i} label={i === answers.length - 1 && i > 1 ? "Add an option" : `Option ${i + 1}`} value={a} maxLength={100} onChange={(e) => set(i, e.target.value)} />)}
      <ToggleRow title="Multiple answers" checked={multiple} onChange={setMultiple} />
      <ToggleRow title="Hide results until it ends" checked={anonymous} onChange={setAnonymous} />
      {error && <p className="error-text" role="alert">{error}</p>}
    </Dialog>
  );
}

const LIVE_OPTIONS = [{ label: "15 minutes", ms: 15 * 60_000 }, { label: "1 hour", ms: 3_600_000 }, { label: "8 hours", ms: 8 * 3_600_000 }];
export function LocationDialog({ target, canShareLive }: { target: ComposeOptions; canShareLive: boolean }) {
  const [pos, setPos] = useState<{ lat: number; lon: number } | null>(null);
  const [center, setCenter] = useState<{ lat: number; lon: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    currentPosition().then((p) => {
      const here = { lat: p.lat, lon: p.lon };
      setPos(here);
      setCenter(here);
    }, (e: Error) => {
      setError(`${e.message}. You can still pick a place on the map.`);
      setPos({ lat: 48.15, lon: 17.11 });
      setCenter({ lat: 48.15, lon: 17.11 });
    });
  }, []);
  const moved = pos && center && Math.hypot(pos.lat - center.lat, pos.lon - center.lon) > 0.0002;
  const own = !error && !moved;
  return (
    <Sheet><SheetPage title="Share location">
      <div className="location-picker">{pos ? <AskedMap lat={pos.lat} lon={pos.lon} zoom={error ? 3 : 14} interactive onMove={(lat, lon) => setCenter({ lat, lon })} /> : <Spinner />}</div>
      {error && <p className="muted">{error}</p>}
      <div className="stack location-actions">
        <Button className="wide-btn" disabled={!center} onClick={() => (closeModal(), attempt(() => sendLocation(target, center!.lat, center!.lon, own)))}>{own ? "Send my location" : "Send this place"}</Button>
        {canShareLive && !error && <Button className="wide-btn" variant="tinted" onClick={() => setLive(!live)}>Share live…</Button>}
      </div>
      {live && <div className="live-options">{LIVE_OPTIONS.map((o) => <Button key={o.ms} variant="tinted" onClick={() => (closeModal(), attempt(() => startLiveLocation(target.roomId, o.ms), `Sharing live location for ${o.label}`))}>{o.label}</Button>)}</div>}
    </SheetPage></Sheet>
  );
}

export function ScheduleDialog({ onPick, onClose = closeModal }: { onPick: (at: number) => Promise<void>; onClose?: () => void }) {
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const [value, setValue] = useState(() => local(new Date(Date.now() + 3_600_000)));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const at = new Date(value).getTime();
  const quick: [string, Date][] = [];
  const evening = new Date();
  evening.setHours(20, 0, 0, 0);
  if (evening.getTime() > Date.now() + 1_800_000) quick.push(["This evening", evening]);
  const morning = new Date(Date.now() + 86_400_000);
  morning.setHours(9, 0, 0, 0);
  quick.push(["Tomorrow morning", morning]);
  const go = async () => {
    if (!(at > Date.now())) return setError("Pick a time in the future");
    setBusy(true);
    try {
      await onPick(at);
      closeModal();
      toast("Message scheduled");
    } catch (e) {
      setError(tooFarAhead(e) ? TOO_FAR : errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog title="Schedule message" onClose={onClose} actions={<><Button variant="plain" onClick={onClose}>Cancel</Button><Button busy={busy} onClick={() => void go()}>Schedule</Button></>}>
      <div className="live-options">{quick.map(([label, d]) => <Button key={label} variant="tinted" onClick={() => setValue(local(d))}>{label}</Button>)}</div>
      <Field type="datetime-local" label="Send at" value={value} min={local(new Date())} onChange={(e) => setValue(e.target.value)} error={error} />
    </Dialog>
  );
}
