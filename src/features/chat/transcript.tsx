/** Voice and video messages as text. Kept in memory only: these are often encrypted messages. */
import { tr } from "@/i18n";
import type { MatrixEvent } from "matrix-js-sdk";
import { create } from "zustand";
import { currentContent } from "@/matrix/events";
import { getClient } from "@/matrix/client";
import { downloadBlob, sourceOf } from "@/matrix/media";
import { canHear, downloadModel, downloadSize, langName, modelOf, NeedsModel, transcribe, useSpeech, wordsToText, type Word } from "@/speech";
import { confirmDialog } from "@/ui/confirm";
import { Icon } from "@/ui/Icon";
import { fileSize } from "@/ui/time";
import { usePlayer } from "./player";

interface Transcript {
  open: boolean;
  status: "working" | "done" | "failed";
  words: Word[];
  /** The model on its way. */
  model?: string;
  note?: string;
}
const useTranscripts = create<Record<string, Transcript>>(() => ({}));
const update = (id: string, t: Partial<Transcript>) => useTranscripts.setState((s) => ({ [id]: { ...(s[id] ?? { open: true, status: "working", words: [] }), ...t } }));

export function askToDownload(size: number, what: string, onConfirm: () => void): void {
  confirmDialog({
    title: tr`Turn speech into text?`,
    text: tr`This happens on your device, so nobody else gets the recording or the text. ${what}, about ${fileSize(size)}, has to be downloaded once. It comes from Telegram's open source page on Hugging Face.`,
    confirm: tr`Download`,
    onConfirm,
  });
}

async function write(ev: MatrixEvent, agreed = false): Promise<void> {
  const id = ev.getId()!;
  const c = currentContent(ev);
  const source = sourceOf(c);
  if (!source) return;
  update(id, { open: true, status: "working", words: [], note: undefined, model: undefined });
  try {
    const blob = await downloadBlob(source, { mimetype: (c.info as { mimetype?: string } | undefined)?.mimetype });
    const { words } = await transcribe(blob, getClient().getRoom(ev.getRoomId())?.name ?? "", (t) => update(id, { words: [...t.words] }));
    update(id, words.length ? { status: "done", words } : { status: "failed", note: tr`No words recognised` });
  } catch (e) {
    if (!(e instanceof NeedsModel)) return update(id, { status: "failed", note: (e as Error).message });
    const { needs } = e;
    const fetchIt = async () => {
      update(id, { open: true, status: "working", model: needs.model });
      try {
        await downloadModel(needs.model);
      } catch (err) {
        return update(id, { status: "failed", note: (err as Error).message, model: undefined });
      }
      await write(ev, true);
    };
    if (agreed) return fetchIt();
    update(id, { open: false, status: "failed" });
    const m = modelOf(needs);
    askToDownload(downloadSize(m), needs.lang ? tr`The model for ${langName(needs.lang)}` : tr`A speech model`, () => void fetchIt());
  }
}

/** The text that came with a voice message. Each word lights up as it's said. */
export function SpokenText({ ev, words }: { ev: MatrixEvent; words: Word[] }) {
  const at = usePlayer((s) => (s.event?.getId() === ev.getId() ? s.position : -1));
  const said = at < 0 ? -1 : words.findLastIndex((w) => w.start <= at);
  return <div className="transcript" dir="auto" aria-label={wordsToText(words)}>{words.map((w, i) => <span key={i} data-said={i === said || undefined}>{i > 0 && !w.join ? " " : ""}{w.text}</span>)}</div>;
}

export function TranscriptButton({ ev }: { ev: MatrixEvent }) {
  const t = useTranscripts((s) => s[ev.getId()!]);
  if (!canHear || ev.isSending()) return null;
  const working = t?.open && t.status === "working";
  return (
    <button type="button" className="to-text" aria-label={t?.open ? tr`Hide text` : tr`Show as text`} aria-expanded={!!t?.open} data-working={working || undefined}
      onClick={(e) => {
        e.stopPropagation();
        if (!t || (t.status === "failed" && !t.open)) void write(ev);
        else update(ev.getId()!, { open: !t.open });
      }}>
      {t?.open ? <Icon name="up" size={18} stroke={2.4} /> : <span aria-hidden>→A</span>}
    </button>
  );
}

export function TranscriptText({ ev }: { ev: MatrixEvent }) {
  const id = ev.getId()!;
  const t = useTranscripts((s) => s[id]);
  const progress = useSpeech((s) => (t?.model ? s.progress[t.model] : undefined));
  const at = usePlayer((s) => (s.event?.getId() === id ? s.position : -1));
  if (!t?.open) return null;
  const said = at < 0 ? -1 : t.words.findLastIndex((w) => w.start <= at);
  return (
    <div className="transcript" dir="auto" aria-live="polite" aria-busy={t.status === "working"} aria-label={wordsToText(t.words) || undefined}>
      {t.words.map((w, i) => <span key={i} data-said={i === said || undefined}>{i > 0 && !w.join ? " " : ""}{w.text}</span>)}
      {t.status === "working" && <span className="transcript-note">{t.model ? tr`Downloading… ${Math.round((progress ?? 0) * 100)}%` : t.words.length ? " …" : tr`Listening…`}</span>}
      {t.note && <span className="transcript-note">{t.note}</span>}
    </div>
  );
}
