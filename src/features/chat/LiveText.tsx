/** The words of a voice message while it is being recorded. They can be sent instead of the recording. */
import { language, tr } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { setSettings, useSettings } from "@/settings";
import { canHear, downloadModel, downloadSize, firstModel, langName, listen, loadInstalled, modelOf, MODELS, useSpeech, wordsToText, type Listener, type LiveText as Heard, type Needs, type Word } from "@/speech";
import { Icon } from "@/ui/Icon";
import { attempt, openMenu, anchorOf, toast } from "@/ui/store";
import { fileSize } from "@/ui/time";
import { askToDownload } from "./transcript";

/** Feed `push` from the start. The words begin once `active`, and include everything said before. The model loads while the microphone is still opening. */
export function useLiveText(title: string, active: boolean) {
  const on = useSettings((s) => s.liveText) && canHear;
  const ready = !!useSpeech((s) => s.installed)?.length;
  const early = useRef<Float32Array[]>([]);
  const listener = useRef<Listener | null>(null);
  /** Seconds of sound that arrived. */
  const seconds = useRef(0);
  const [heard, setHeard] = useState<Heard | null>(null);
  const [needs, setNeeds] = useState<Needs | null>(null);
  useEffect(() => {
    if (on) void loadInstalled();
  }, [on]);
  useEffect(() => {
    if (!on || !active || !ready || listener.current) return;
    const l = listen(title, { onText: (t) => setHeard({ ...t }), onNeeds: setNeeds, onError: (e) => toast(e.message) });
    listener.current = l;
    early.current.forEach(l.push);
    early.current = [];
  }, [on, active, ready]);
  useEffect(() => () => listener.current?.cancel(), []);
  return {
    on, ready, heard, needs,
    push: (pcm: Float32Array) => {
      if (!on) return;
      seconds.current += pcm.length / 16_000;
      if (listener.current) listener.current.push(pcm);
      else early.current.push(pcm);
    },
    setLanguage: (lang: string | null) => {
      setSettings({ speechLang: lang });
      setNeeds(null);
      listener.current?.setLanguage(lang);
    },
    fetchMissing: async (n: Needs) => {
      await downloadModel(modelOf(n).id);
      setNeeds(null);
      listener.current?.retry();
    },
    /** Whether most of a recording of this length never got here. */
    missed: (ms: number) => seconds.current < ms / 2000,
    /** The words of the whole recording. */
    finish: async (): Promise<Word[]> => (await listener.current?.finish()) ?? [],
  };
}

const SENDS = [["both", tr`Both`], ["voice", tr`Voice`], ["text", tr`Text`]] as const;

/** What was said so far, and what to send of it. While a finger holds the button it only shows the words. */
export function LiveCard({ live, held, busy, onEdit }: { live: ReturnType<typeof useLiveText>; held: boolean; busy: boolean; onEdit: () => void }) {
  const sends = useSettings((s) => s.voiceSend);
  const fixed = useSettings((s) => s.speechLang);
  const progress = useSpeech((s) => Object.values(s.progress)[0]);
  const text = useRef<HTMLDivElement>(null);
  const { heard, needs } = live;
  useEffect(() => {
    if (text.current) text.current.scrollTop = text.current.scrollHeight;
  }, [heard]);
  if (!live.on) return null;
  if (progress !== undefined) return <div className="live-offer" role="status">{tr`Downloading… ${Math.round(progress * 100)}%`}</div>;
  if (!live.ready) {
    const m = firstModel();
    return <button type="button" className="live-offer" onClick={() => askToDownload(downloadSize(m), tr`The model for ${names(m.langs)}`, () => attempt(() => live.fetchMissing({ model: m.id, lang: null })))}><b>→A</b> {tr`Write this out as text`}</button>;
  }
  const edit = () => void (!busy && !held && onEdit());
  const words = wordsToText(heard?.words ?? []);
  const draft = wordsToText(heard?.draft ?? []);
  const pickLanguage = (e: React.MouseEvent) => {
    const have = useSpeech.getState().installed ?? [];
    const langs = [...new Set(MODELS.filter((m) => have.includes(m.id)).flatMap((m) => m.langs))];
    openMenu([
      { label: tr`Detect automatically`, checked: fixed === null, onSelect: () => live.setLanguage(null) },
      ...langs.map((l, i) => ({ label: langName(l), checked: fixed === l, separator: i === 0, onSelect: () => live.setLanguage(l) })),
    ], anchorOf(e));
  };
  return (
    <div className="live-card" role="group" aria-label={tr`What you said`} onMouseDown={(e) => e.preventDefault()}>
      <div className="live-top">
        <button type="button" className="live-lang" aria-label={tr`Language`} onClick={pickLanguage}>{fixed ? langName(fixed) : heard ? langName(heard.lang) : tr`Detecting…`}<Icon name="down" size={14} /></button>
        {needs?.lang && <button type="button" className="live-lang" onClick={() => attempt(() => live.fetchMissing(needs))}>{tr`Get ${langName(needs.lang)} · ${fileSize(downloadSize(modelOf(needs)))}`}</button>}
        <span className="grow" />
        {!held && <div className="segmented live-sends" role="radiogroup" aria-label={tr`What to send`}>{SENDS.map(([id, label]) => <button key={id} type="button" role="radio" aria-checked={sends === id} aria-selected={sends === id} onClick={() => setSettings({ voiceSend: id })}>{label}</button>)}</div>}
      </div>
      {words || draft
        ? <div ref={text} className="live-text" role="button" tabIndex={0} dir="auto" title={tr`Edit before sending`} data-off={sends === "voice" || undefined} onClick={edit} onKeyDown={(e) => e.key === "Enter" && edit()}>{words}{draft && <span className="live-draft">{words && !heard?.draft[0]?.join ? " " : ""}{draft}</span>}</div>
        : <div className="live-text live-draft">{tr`Listening…`}</div>}
    </div>
  );
}
const names = (langs: string[]) => new Intl.ListFormat(language).format([...new Set(langs.map((l) => langName(l.split(/[-_]/)[0]!)))]);
