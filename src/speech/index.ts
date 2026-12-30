/** Speech to text on this device. The audio and the words never leave it. */
import { tr } from "@/i18n";
import { create } from "zustand";
import { systemLanguages } from "@/platform";
import { getSettings, setSettings } from "@/settings";
import { BASE, MODELS, modelFor, type Model } from "./models";
import type { Needs, Reply, Request, Word } from "./protocol";

export { langName, MODELS, baseLang } from "./models";
export { wordsToText, type Needs, type Word } from "./protocol";

interface SpeechState {
  /** Models on this device. Null until known. */
  installed: string[] | null;
  /** Downloads under way, 0 to 1. */
  progress: Record<string, number>;
}
export const useSpeech = create<SpeechState>(() => ({ installed: null, progress: {} }));
export const speaks = () => deviceLangs;
export const canHear = typeof WebAssembly !== "undefined" && typeof Worker !== "undefined" && typeof DecompressionStream !== "undefined" && typeof indexedDB !== "undefined" && typeof OfflineAudioContext !== "undefined";
let deviceLangs: readonly string[] = navigator.languages;
// The system knows more than the web view, such as the keyboards in use.
void systemLanguages().then((l) => l.length && (deviceLangs = l), () => undefined);
const ownLangs = () => [...new Set([getSettings().lastSpeechLang, ...deviceLangs].filter((l): l is string => !!l))];

/** Carries what is missing, so the interface can offer to download it. */
export class NeedsModel extends Error {
  constructor(readonly needs: Needs) {
    super(tr`A speech model is missing`);
  }
}

/* ---------- the worker ---------- */

interface Job {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  onText?: (t: LiveText) => void;
  onNeeds?: (n: Needs) => void;
}
export interface LiveText {
  words: Word[];
  /** Not final yet. */
  draft: Word[];
  lang: string;
}
let worker: Worker | null = null;
let ids = 0;
let idle: ReturnType<typeof setTimeout> | undefined;
const jobs = new Map<number, Job>();

function wake(): Worker {
  clearTimeout(idle);
  if (worker) return worker;
  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: document.baseURI });
  worker.onmessage = ({ data: r }: MessageEvent<Reply>) => {
    if (r.type === "progress") return useSpeech.setState((s) => ({ progress: { ...s.progress, [r.model]: r.value } }));
    const job = jobs.get(r.id);
    if (!job) return;
    if (r.type === "text") return job.onText?.(r);
    if (r.type === "needs") return job.onNeeds?.(r.needs);
    if (r.type === "done") job.resolve(r.value);
    else job.reject(r.needs ? new NeedsModel(r.needs) : new Error(r.message));
    settle(r.id);
  };
  worker.onerror = (e) => {
    e.preventDefault();
    worker?.terminate();
    worker = null;
    const all = [...jobs.values()];
    jobs.clear();
    all.forEach((j) => j.reject(new Error(tr`Speech recognition stopped`)));
  };
  return worker;
}
/** The models take about 100 MB of memory, so they go when nobody has used them for a while. */
function settle(id: number): void {
  jobs.delete(id);
  if (jobs.size) return;
  clearTimeout(idle);
  idle = setTimeout(() => {
    worker?.terminate();
    worker = null;
  }, 120_000);
}
/** Gives back the model's memory at once, unless it's busy. A frozen app's timers don't run, so leaving can't wait for them. */
export function freeSpeech(): void {
  if (jobs.size || !worker) return;
  clearTimeout(idle);
  worker.terminate();
  worker = null;
}
type Ask = Request extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;
function ask<T>(r: Ask, on: Pick<Job, "onText" | "onNeeds"> = {}): { id: number; result: Promise<T> } {
  const id = ++ids;
  const result = new Promise<T>((resolve, reject) => jobs.set(id, { resolve, reject, ...on }));
  wake().postMessage({ ...r, id });
  return { id, result };
}

/* ---------- models ---------- */

const setInstalled = (installed: string[]) => useSpeech.setState({ installed });
export async function loadInstalled(): Promise<string[]> {
  const have = useSpeech.getState().installed;
  if (have) return have;
  if (!canHear) return setInstalled([]), [];
  try {
    const list = await ask<string[]>({ type: "installed" }).result;
    setInstalled(list);
    return list;
  } catch {
    return []; // Not remembered. The next recording asks again.
  }
}
export async function downloadModel(model: string): Promise<void> {
  try {
    setInstalled(await ask<string[]>({ type: "download", model }).result);
  } finally {
    useSpeech.setState((s) => {
      const { [model]: _, ...progress } = s.progress;
      return { progress };
    });
  }
}
export async function removeModel(model: string): Promise<void> {
  setInstalled(await ask<string[]>({ type: "remove", model }).result);
}
/** The model to start with before anything was heard: the one for the person's own languages. */
export function firstModel(): Model {
  const own = ownLangs();
  const langs = getSettings().speechLang ? [getSettings().speechLang!] : own;
  return langs.map((l) => modelFor(l, [], own)).find((m) => !!m) ?? modelFor("en", [], own)!;
}
export const modelOf = (needs: Needs): Model => MODELS.find((m) => m.id === needs.model) ?? firstModel();
/** What downloading a model takes, with the shared files if they aren't here yet. */
export const downloadSize = (m: Model) => m.bytes + (useSpeech.getState().installed?.length ? 0 : Object.values(BASE).reduce((n, f) => n + f.bytes, 0));

/* ---------- recordings ---------- */

const MAX_SECONDS = 60 * 60;
/** The sound of an audio or video file as 16 kHz mono. */
async function toPcm(blob: Blob): Promise<Float32Array> {
  let sound: AudioBuffer;
  try {
    sound = await new OfflineAudioContext(1, 1, 16_000).decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new Error(tr`This device can't read the recording`);
  }
  if (sound.duration > MAX_SECONDS) throw new Error(tr`This recording is too long to write out`);
  const mono = sound.getChannelData(0).slice();
  for (let c = 1; c < sound.numberOfChannels; c++) {
    const other = sound.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i]! += other[i]!;
  }
  if (sound.numberOfChannels > 1) for (let i = 0; i < mono.length; i++) mono[i]! /= sound.numberOfChannels;
  return mono;
}
export async function transcribe(blob: Blob, title: string, onText: (t: LiveText) => void): Promise<{ words: Word[]; lang: string | null }> {
  // Someone else's message: only the browser's languages help here, and only in doubt.
  return ask<{ words: Word[]; lang: string | null }>({ type: "transcribe", pcm: await toPcm(blob), title, own: ownLangs() }, { onText }).result;
}

/* ---------- live speech ---------- */

export interface Listener {
  push(pcm: Float32Array): void;
  setLanguage(lang: string | null): void;
  /** After a missing model has arrived. */
  retry(): void;
  /** Writes the rest and returns everything. */
  finish(): Promise<Word[]>;
  cancel(): void;
}
export function listen(title: string, on: { onText: (t: LiveText) => void; onNeeds: (n: Needs) => void; onError: (e: Error) => void }): Listener {
  const { speechLang, lastSpeechLang } = getSettings();
  const { id, result } = ask<{ words: Word[]; lang: string | null }>({ type: "live", lang: speechLang, hint: lastSpeechLang, title, own: ownLangs() }, on);
  result.catch(on.onError);
  const tell = (r: Request) => jobs.has(id) && worker?.postMessage(r);
  return {
    push: (pcm) => tell({ type: "push", id, pcm }),
    setLanguage: (lang) => tell({ type: "language", id, lang }),
    retry: () => tell({ type: "retry", id }),
    finish: async () => {
      tell({ type: "finish", id });
      const { words, lang } = await result;
      if (words.length && lang) setSettings({ lastSpeechLang: lang });
      return words;
    },
    cancel: () => tell({ type: "cancel", id }),
  };
}

/** Passes on what a microphone hears. Silent: nothing goes to the speakers. */
export async function tapMicrophone(ctx: AudioContext, source: AudioNode, onPcm: (pcm: Float32Array) => void): Promise<void> {
  await ctx.audioWorklet.addModule(new URL("speech/tap.js", document.baseURI));
  const tap = new AudioWorkletNode(ctx, "kite-tap", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
  tap.port.onmessage = ({ data }: MessageEvent<Float32Array>) => onPcm(data);
  // Browsers only run what is connected. The tap writes no output.
  source.connect(tap).connect(ctx.destination);
}
