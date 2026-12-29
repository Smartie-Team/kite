/**
 * Whether news get all the way through. One round is: Kite asks, the server answers, and the SDK gets done with the answer, which
 * shows in that it asks again. Everything that says "up to date" goes by finished rounds, and everything that repairs something by
 * one that doesn't end, whatever the reason is.
 */
export type Stage =
  /** Before the first answer, or signing in, which may take minutes. */
  | "first"
  | "asking"
  | "working"
  /** Nobody asks. The SDK does something else first, such as renewing the session or waiting for the network. */
  | "idle";

/** Time that this page was really running. Seconds while the device slept don't count, and what came before isn't forgotten. */
const BEAT_MS = 1000;
let awake = 0;
let beat = Date.now();
const listeners = new Set<() => void>();
export const onBeat = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
const tick = () => {
  const now = Date.now();
  awake += Math.min(Math.max(now - beat, 0), 2 * BEAT_MS);
  beat = now;
  listeners.forEach((f) => f());
};
setInterval(tick, BEAT_MS);

let stage: Stage = "first";
let since = 0;
/** When Kite came to the front, by the clock and in time awake. */
let shownAt = Date.now();
let shownAwake = 0;
/** When the question was sent whose answer is being dealt with, and that of the last one that's done. */
let askedAt = 0;
let doneAt = 0;

export const stageNow = (): { stage: Stage; for: number } => ({ stage, for: awake - since });
/** The answer that's being dealt with was here before Kite came to the front, and that's this long ago. */
export const leftOver = (): number => (stage === "working" && since < shownAwake ? awake - shownAwake : 0);
/** How long Kite has been in front, in time awake. */
export const shownFor = (): number => awake - shownAwake;

export function enter(next: Stage, sent?: number): void {
  if (next === "asking" && askedAt) {
    doneAt = askedAt;
    askedAt = 0;
    note("done", awake - since);
    queueMicrotask(() => listeners.forEach((f) => f()));
  }
  if (next === "working" || next === "first") askedAt = sent ?? Date.now();
  if (next === "idle") askedAt = 0;
  if (next !== stage) since = awake;
  stage = next;
}
export function cameToFront(): void {
  tick();
  shownAt = Date.now();
  shownAwake = awake;
  note(`front, ${stage}`, awake - since);
}
document.addEventListener("visibilitychange", () => (document.visibilityState === "visible" ? cameToFront() : (note("back", 0), keep())));

/** Whether everything the server had when Kite came to the front is here. An answer that was asked for earlier doesn't say so. */
export const caughtUp = (): boolean => doneAt >= shownAt;

/* ---------- what happened, for reports ---------- */

const LOG = "kite.rounds";
const KEPT = 80;
/** Only times and what was going on. Nothing about chats or people. */
const log: string[] = (() => {
  try {
    return JSON.parse(localStorage.getItem(LOG) ?? "[]") as string[];
  } catch {
    return [];
  }
})();
let same = 0;
export function note(what: string, ms: number): void {
  // Round after round without trouble is one line.
  const plain = what === "done" && ms < 2000;
  if (plain && ++same > 1) return void (log[log.length - 1] = `${new Date().toISOString().slice(11, 19)} ${same} rounds`);
  if (!plain) same = 0;
  log.push(`${new Date().toISOString().slice(11, 19)} ${plain ? "1 round" : what}${!plain && ms ? ` ${(ms / 1000).toFixed(1)} s` : ""}`);
  log.splice(0, log.length - KEPT);
}
let forgotten = false;
/** While everything is being deleted. This page still closes after that, and mustn't write anything down again. */
export function forgetRounds(): void {
  forgotten = true;
  localStorage.removeItem(LOG);
}
export function keep(): void {
  if (forgotten) return;
  try {
    localStorage.setItem(LOG, JSON.stringify(log));
  } catch { /* Without room there are more important things. */ }
}
export const roundLog = (): string => log.join("\n");
