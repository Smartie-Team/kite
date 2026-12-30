/// <reference lib="webworker" />
/** Runs Telegram's tinyasr and tinylid (GPL-3.0-or-later). Audio never leaves this worker. */
import { tr } from "@/i18n";
import { BASE, MODELS, SPOKEN, modelFor, urlOf, type ModelFile } from "./models";
import type { Needs, Reply, Request, Word } from "./protocol";

const RATE = 16_000;
const send = (r: Reply) => postMessage(r);
class Missing extends Error {
  constructor(readonly needs: Needs) {
    super(tr`A speech model is missing`);
  }
}

/* ---------- files on this device ---------- */

let opened: Promise<IDBDatabase> | null = null;
const db = () =>
  (opened ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("kite-speech", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onsuccess = () => {
      req.result.onclose = () => (opened = null);
      resolve(req.result);
    };
    req.onerror = () => {
      opened = null;
      reject(req.error);
    };
  }));
/** iOS closes databases of apps that were in the background, sometimes without a word. Then a second try opens it again. */
async function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  try {
    return await once(mode, run);
  } catch (e) {
    if ((e as Error)?.name === "QuotaExceededError") throw e;
    opened = null;
    return once(mode, run);
  }
}
async function once<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction("files", mode);
    const req = run(t.objectStore("files"));
    t.oncomplete = () => resolve(req.result);
    t.onerror = t.onabort = () => reject(t.error ?? req.error);
  });
}
const FILES = [...Object.values(BASE), ...MODELS];
/** Files are stored under their fingerprint, so a newer release never mixes with an older one. */
async function files(): Promise<Set<string>> {
  const keys = new Set((await store("readonly", (s) => s.getAllKeys())).map(String));
  for (const k of keys) if (!FILES.some((f) => f.sha256 === k)) void store("readwrite", (s) => s.delete(k)).catch(() => undefined);
  return keys;
}
const hasBase = (have: Set<string>) => Object.values(BASE).every((f) => have.has(f.sha256));
async function installed(): Promise<string[]> {
  const have = await files();
  return hasBase(have) ? MODELS.filter((m) => have.has(m.sha256)).map((m) => m.id) : [];
}

async function fetchFile(f: ModelFile, onBytes: (n: number) => void): Promise<void> {
  const res = await fetch(urlOf(f), { credentials: "omit", referrerPolicy: "no-referrer" });
  if (!res.ok || !res.body) throw new Error(tr`The download failed (${res.status})`);
  const data = new Uint8Array(f.bytes);
  let at = 0;
  for (const reader = res.body.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > data.length) throw new Error(tr`The download doesn't match the official file`);
    data.set(value, at);
    at += value.length;
    onBytes(value.length);
  }
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hash !== f.sha256) throw new Error(tr`The download doesn't match the official file`);
  await store("readwrite", (s) => s.put(data.buffer, f.sha256));
}
const downloads = new Map<string, Promise<void>>();
function download(model: string): Promise<void> {
  let job = downloads.get(model);
  if (!job) {
    job = (async () => {
      const have = await files();
      const todo = [...Object.values(BASE), ...MODELS.filter((m) => m.id === model)].filter((f) => !have.has(f.sha256));
      const total = todo.reduce((n, f) => n + f.bytes, 0);
      let loaded = 0;
      let shown = 0;
      const onBytes = (n: number) => {
        loaded += n;
        if (loaded - shown < total / 100) return;
        shown = loaded;
        send({ type: "progress", model, value: loaded / total });
      };
      send({ type: "progress", model, value: 0 });
      for (const f of todo) await fetchFile(f, onBytes);
    })().finally(() => downloads.delete(model));
    downloads.set(model, job);
  }
  return job;
}
async function unpacked(f: ModelFile): Promise<Uint8Array> {
  const data = await store<ArrayBuffer>("readonly", (s) => s.get(f.sha256) as IDBRequest<ArrayBuffer>);
  if (!data) throw new Error(tr`A speech file is missing`);
  return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}

/* ---------- the engine ---------- */

type Fn = (...args: number[]) => number;
class Engine {
  private model: { id: string; ptr: number } | null = null;
  private lid = 0;
  private readonly err: number;
  private constructor(private readonly x: Record<string, Fn> & { memory: WebAssembly.Memory }) {
    this.err = this.x.tinyasr_alloc!(512);
  }
  static async create(): Promise<Engine> {
    const get = async (name: string) => (await fetch(new URL(`speech/${name}.wasm`, self.name /* the page's address */))).arrayBuffer();
    let code = await get("tinyasr-relaxed");
    // Safari doesn't have relaxed SIMD everywhere.
    if (!WebAssembly.validate(code)) code = await get("tinyasr");
    const { instance } = await WebAssembly.instantiate(code, { env: { now: () => performance.now() / 1000 } });
    const e = new Engine(instance.exports as never);
    const [vad, lid] = [await unpacked(BASE.vad), await unpacked(BASE.lid)];
    e.lid = e.pass(lid, (p) => e.x.tinylid_load!(p, lid.length));
    if (!e.lid) throw new Error(tr`Couldn't start language detection`);
    e.pass(vad, (p) => e.x.tinylid_set_vad!(e.lid, p, vad.length));
    return e;
  }

  /** Lends bytes to the engine for one call. */
  private pass<T>(data: Uint8Array | Float32Array, run: (ptr: number) => T): T {
    const size = Math.max(1, data.byteLength);
    const ptr = this.x.tinyasr_alloc!(size);
    new Uint8Array(this.x.memory.buffer, ptr, data.byteLength).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    try {
      return run(ptr);
    } finally {
      this.x.tinyasr_dealloc!(ptr, size);
    }
  }
  private str<T>(s: string, run: (ptr: number) => T): T {
    return this.pass(new TextEncoder().encode(`${s}\0`), run);
  }
  private read(ptr: number): string | null {
    if (!ptr) return null;
    const m = new Uint8Array(this.x.memory.buffer);
    return new TextDecoder().decode(m.slice(ptr, m.indexOf(0, ptr)));
  }

  async use(id: string): Promise<void> {
    if (this.model?.id === id) return;
    const m = MODELS.find((x) => x.id === id)!;
    if (this.model) this.x.tinyasr_free!(this.model.ptr);
    this.model = null;
    const [asr, vad, para] = [await unpacked(m), await unpacked(BASE.vad), await unpacked(BASE.para)];
    const ptr = this.pass(asr, (a) => this.pass(vad, (v) => this.x.tinyasr_load!(a, asr.length, v, vad.length, this.err, 512)));
    if (!ptr) throw new Error(this.read(this.err) || tr`Couldn't load the speech model`);
    this.pass(para, (p) => this.x.tinyasr_set_para!(ptr, p, para.length, this.err, 512));
    this.model = { id, ptr };
  }
  /** Only the speech, without noise and pauses. */
  speech(pcm: Float32Array): Float32Array {
    return this.pass(pcm, (p) => this.pass(new Float32Array(pcm.length), (out) => {
      const n = Number(this.x.tinylid_speech!(this.lid, p, pcm.length, out));
      return n > 0 ? new Float32Array(this.x.memory.buffer, out, n).slice() : new Float32Array(0);
    }));
  }
  /** Which of the languages is spoken, and how sure that is. */
  detect(pcm: Float32Array, among: string[]): { lang: string; sure: number } | null {
    return this.pass(pcm, (p) => this.str(among.join(","), (c) => this.pass(new Uint8Array(40), (out) => {
      if (this.x.tinylid_detect!(this.lid, p, pcm.length, c, out, 32, out + 32) !== 1) return null;
      return { lang: this.read(out)!, sure: new DataView(this.x.memory.buffer).getFloat32(out + 32, true) };
    })));
  }

  private ready(ptr: number, title: string, kind: "file" | "session"): number {
    if (!ptr) throw new Error(this.read(this.err) || tr`Couldn't start writing`);
    // The chat's name helps to spell names right.
    if (title) this.str(title, (t) => (this.x[`tinyasr_${kind}_set_context`] as unknown as (...a: number[]) => void)(ptr, t, 0, 0, 0));
    return ptr;
  }
  async file(lang: string, pcm: Float32Array, title: string, onWords: (w: Word[]) => void): Promise<void> {
    const x = this.x;
    const f = this.ready(this.str(lang, (l) => x.tinyasr_file_new!(this.model!.ptr, l, 0, this.err, 512)), title, "file");
    try {
      const drain = async () => {
        for (let r; (r = this.read(x.tinyasr_file_next!(f))); await breathe()) onWords(JSON.parse(r) as Word[]);
      };
      for (let i = 0; i < pcm.length; i += RATE * 30) {
        const part = pcm.subarray(i, i + RATE * 30);
        this.pass(part, (p) => x.tinyasr_file_push!(f, p, part.length));
        await drain();
      }
      x.tinyasr_file_finish!(f);
      await drain();
    } finally {
      x.tinyasr_file_free!(f);
    }
  }
  session(lang: string, title: string) {
    const x = this.x;
    const s = this.ready(this.str(lang, (l) => x.tinyasr_session_new!(this.model!.ptr, l, 0, 0, 0, this.err, 512)), title, "session");
    const events = (p: number) => JSON.parse(this.read(p) ?? "[]") as SessionEvent[];
    return {
      push: (pcm: Float32Array) => this.pass(pcm, (p) => events(x.tinyasr_session_push!(s, p, pcm.length))),
      finish: () => events(x.tinyasr_session_finish!(s)),
      free: () => void x.tinyasr_session_free!(s),
    };
  }
}
type SessionEvent = { type: "commit" | "replace"; words: Word[] } | { type: "partial"; open: Word[]; tail: Word[] } | { type: "eou" };

/** Lets waiting messages in between two steps. */
const channel = new MessageChannel();
const waiting: (() => void)[] = [];
channel.port1.onmessage = () => waiting.shift()?.();
const breathe = () => new Promise<void>((r) => (waiting.push(r), channel.port2.postMessage(0)));

let engine: Promise<Engine> | null = null;
async function start(): Promise<Engine> {
  if (!hasBase(await files())) throw new Missing({ model: "base", lang: null });
  engine ??= Engine.create();
  engine.catch(() => (engine = null));
  return engine;
}
/** One job at a time: only one model is in memory. */
let last: Promise<unknown> = Promise.resolve();
function alone<T>(run: () => Promise<T>): Promise<T> {
  const mine = last.then(run, run);
  last = mine.catch((e) => {
    if (e instanceof WebAssembly.RuntimeError) engine = null; // It stopped for good. The next job gets a new one.
  });
  return mine;
}
/** Someone who speaks now goes before a message being written out, which starts again afterwards. */
let speaking = 0;
class Interrupted extends Error {}
async function inTurn(r: Extract<Request, { type: "transcribe" }>): Promise<unknown> {
  for (;;) {
    try {
      return await alone(() => transcribe(r));
    } catch (e) {
      if (!(e instanceof Interrupted)) throw e;
    }
  }
}
async function missingFor(lang: string, own: string[]): Promise<Needs | null> {
  const have = await installed();
  const m = modelFor(lang, have, own);
  return m && !have.includes(m.id) ? { model: m.id, lang } : null;
}
async function load(e: Engine, lang: string, own: string[]): Promise<string> {
  const missing = await missingFor(lang, own);
  if (missing) throw new Missing(missing);
  const m = modelFor(lang, await installed(), own);
  if (!m) throw new Error(tr`This language isn't supported yet`);
  await e.use(m.id);
  return m.langs.find((l) => l === lang) ?? m.langs.find((l) => l.split(/[-_]/)[0] === lang.split(/[-_]/)[0])!;
}
/** Listens for any language first. In doubt, one of the person's own languages is likelier. */
function pick(e: Engine, speech: Float32Array, own: string[]): { lang: string; sure: number } | null {
  const any = e.detect(speech, SPOKEN);
  if (!any || any.sure >= 0.6) return any;
  const mine = SPOKEN.filter((l) => own.some((o) => o.split(/[-_]/)[0] === l.split(/[-_]/)[0]));
  const guess = mine.length ? e.detect(speech, mine) : null;
  return guess && guess.sure >= 0.5 ? { lang: guess.lang, sure: any.sure } : any;
}

async function transcribe(r: Extract<Request, { type: "transcribe" }>): Promise<{ words: Word[]; lang: string | null }> {
  if (speaking) throw new Interrupted();
  const e = await start();
  const speech = e.speech(r.pcm.subarray(0, RATE * 90));
  const heard = speech.length >= RATE * 0.4 ? pick(e, speech, r.own) : null;
  if (!heard) return { words: [], lang: null };
  const lang = await load(e, heard.lang, r.own);
  const words: Word[] = [];
  await e.file(lang, r.pcm, r.title, (w) => {
    if (speaking) throw new Interrupted();
    words.push(...w);
    send({ type: "text", id: r.id, words, draft: [], lang });
  });
  return { words, lang };
}

/* ---------- live speech ---------- */

/** After how much speech, in seconds, to listen for the language again. */
const CHECKS = [1, 2, 5, 10];
class Live {
  private audio = new Float32Array(RATE * 60);
  private length = 0;
  private fed = 0;
  private checkedAt = 0;
  private checks = 0;
  private confirmed = false;
  private lang: string | null = null;
  private wanted: string | null = null;
  private session: ReturnType<Engine["session"]> | null = null;
  private words: Word[] = [];
  private draft: Word[] = [];
  private wake: (() => void) | null = null;
  private ending: "finish" | "cancel" | null = null;
  private fixed: string | null;
  private restart = true;
  /** There is something the screen doesn't show yet. */
  private unsaid = false;

  constructor(private readonly r: Extract<Request, { type: "live" }>) {
    this.fixed = r.lang;
  }
  push(pcm: Float32Array) {
    if (this.length + pcm.length > this.audio.length) {
      const bigger = new Float32Array(this.audio.length * 2);
      bigger.set(this.audio);
      this.audio = bigger;
    }
    this.audio.set(pcm, this.length);
    this.length += pcm.length;
    this.wake?.();
  }
  setLanguage(lang: string | null) {
    this.fixed = lang;
    this.confirmed = false;
    this.wanted = null;
    this.checks = this.checkedAt = 0;
    this.restart = true;
    this.wake?.();
  }
  retry() {
    this.restart = true;
    this.wake?.();
  }
  end(how: "finish" | "cancel") {
    this.ending = how;
    this.wake?.();
  }

  async run(): Promise<{ words: Word[]; lang: string | null }> {
    let e: Engine | null = null;
    try {
      while (this.ending !== "cancel") {
        try {
          e ??= await start();
          if (this.restart) {
            this.restart = false;
            const first = this.fixed ?? this.wanted ?? this.r.hint;
            // Starting in the last language shows words at once. It isn't worth a download before anything was heard.
            if (first && (this.fixed || this.wanted || (await installed()).some((id) => MODELS.find((m) => m.id === id)!.langs.includes(first)))) await this.write(e, first);
          }
          if (!this.fixed && this.checks < CHECKS.length) await this.listen(e);
          if (this.session && this.fed < this.length) {
            const part = this.audio.subarray(this.fed, Math.min(this.length, this.fed + 5_120));
            this.fed += part.length;
            this.take(this.session.push(part));
            await breathe();
            continue;
          }
        } catch (err) {
          if (!(err instanceof Missing)) throw err;
          if (this.ending) break;
          send({ type: "needs", id: this.r.id, needs: err.needs });
        }
        if (this.ending) break;
        await new Promise<void>((r) => (this.wake = r));
        this.wake = null;
      }
      if (this.ending === "finish" && e) {
        // A short phrase may have ended before the language was clear.
        if (!this.fixed && !this.confirmed) await this.listen(e, true).catch((err) => { if (!(err instanceof Missing)) throw err; });
        while (this.session && this.fed < this.length) {
          const part = this.audio.subarray(this.fed, Math.min(this.length, this.fed + 5_120));
          this.fed += part.length;
          this.take(this.session.push(part));
          await breathe();
        }
        if (this.session) this.take(this.session.finish());
      }
      return { words: [...this.words, ...this.draft], lang: this.lang };
    } finally {
      this.session?.free();
    }
  }

  private async listen(e: Engine, now = false): Promise<void> {
    if (!now && this.length - this.checkedAt < RATE / 2) return;
    this.checkedAt = this.length;
    const speech = e.speech(this.audio.subarray(0, Math.min(this.length, RATE * 60)));
    const seconds = speech.length / RATE;
    if (seconds < (now ? 0.4 : CHECKS[this.checks]!)) return;
    while (!now && this.checks < CHECKS.length && CHECKS[this.checks]! <= seconds) this.checks++;
    const heard = pick(e, speech, this.r.own);
    if (!heard) return;
    const enough = now ? 0.45 : this.confirmed ? 0.8 : 0.6;
    if (heard.sure >= enough) {
      this.confirmed = true;
      await this.write(e, heard.lang);
    } else if (!this.session && (now || seconds >= 2)) await this.write(e, heard.lang);
  }
  /** Writes everything said so far in this language, from the beginning. */
  private async write(e: Engine, wanted: string): Promise<void> {
    if (this.session && this.lang === wanted) return;
    this.wanted = wanted;
    const missing = await missingFor(wanted, this.r.own);
    if (missing) {
      // Carry on in the language so far, and offer the right one.
      if (!this.session) throw new Missing(missing);
      return send({ type: "needs", id: this.r.id, needs: missing });
    }
    this.session?.free();
    this.session = null;
    this.lang = await load(e, wanted, this.r.own);
    this.session = e.session(this.lang, this.r.title);
    this.fed = 0;
    this.words = [];
    this.draft = [];
    // Shown at once, so a change of language is visible even before the first new words.
    this.unsaid = true;
    this.show();
  }
  private take(events: SessionEvent[]): void {
    if (events.length) this.unsaid = true;
    for (const ev of events) {
      if (ev.type === "commit") this.words.push(...ev.words);
      if (ev.type === "replace") this.words = ev.words;
      if (ev.type === "commit" || ev.type === "replace") this.draft = [];
      if (ev.type === "partial") this.draft = [...ev.open, ...ev.tail];
    }
    // While catching up in another language, half a sentence would only flicker. Whole ones may show. What's left shows
    // once everything is heard, even if the last part was silence and brought nothing new.
    if (this.fed >= this.length - RATE * 2 || events.some((ev) => ev.type === "commit")) this.show();
  }
  private show(): void {
    if (!this.unsaid) return;
    this.unsaid = false;
    send({ type: "text", id: this.r.id, words: this.words, draft: this.draft, lang: this.lang! });
  }
}
const live = new Map<number, Live>();

/* ---------- messages ---------- */

function answer(id: number, job: Promise<unknown>): void {
  job.then(
    (value) => send({ type: "done", id, value }),
    (e: Error) => send({ type: "error", id, message: e.message, needs: e instanceof Missing ? e.needs : undefined }),
  );
}
self.onmessage = ({ data: r }: MessageEvent<Request>) => {
  if (r.type === "installed") answer(r.id, installed());
  else if (r.type === "download") answer(r.id, download(r.model).then(installed));
  else if (r.type === "remove") {
    const f = MODELS.find((m) => m.id === r.model);
    answer(r.id, store("readwrite", (s) => s.delete(f?.sha256 ?? "")).then(installed));
  } else if (r.type === "transcribe") answer(r.id, inTurn(r));
  else if (r.type === "live") {
    const l = new Live(r);
    live.set(r.id, l);
    speaking++;
    answer(r.id, alone(() => l.run()).finally(() => (speaking--, live.delete(r.id))));
  } else {
    const l = live.get(r.id);
    if (r.type === "push") l?.push(r.pcm);
    else if (r.type === "language") l?.setLanguage(r.lang);
    else if (r.type === "retry") l?.retry();
    else l?.end(r.type);
  }
};
