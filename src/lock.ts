import { tr } from "@/i18n";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { activeAccount, listAccounts } from "./matrix/session";
import { clock, secureStore } from "./platform";

/**
 * The passcode lock. It hides Kite from whoever picks up the device. It doesn't encrypt anything: the keys for that are in
 * the Keychain.
 *
 * There is one main passcode, and there can be others: one for a single account, one that deletes everything, and one that
 * deletes everything but one account. All of them look the same, so that Kite can ask for any of them with one screen, and
 * they share a salt, so that it has to compute only once.
 */

/** Six digits, four digits, or any text. `old` is a passcode from before Kite knew the difference. */
export type Kind = "six" | "four" | "text" | "old";
export const LENGTH: Record<Kind, number | null> = { six: 6, four: 4, text: null, old: null };

/** Only hashes. Kept in the Keychain, so nobody finds out from Kite's files which passcodes there are. */
export interface Codes {
  salt: string;
  /** What the main passcode looks like. In here so that the two can never disagree, or nobody could enter it. */
  kind?: Kind;
  main: string;
  /** Accounts that open with a passcode of their own. */
  own: Record<string, string>;
  wipe?: string;
  /** Deletes everything but this account. If it has gone from the device, that's everything. */
  only?: { hash: string; userId: string };
}
interface LockState {
  on: boolean;
  kind: Kind;
  biometrics: boolean;
  /** The account that Face ID opens. Null means the last one used. */
  opens: string | null;
  autoLockMinutes: number;
  /** The account last used with the main passcode. */
  last?: string;
  /** From before 0.3, when the hash was here. It moves to the Keychain on the next start. */
  moving?: { hash: string; salt: string };
}
const OFF = { on: false, kind: "six" as Kind, biometrics: false, opens: null, last: undefined, moving: undefined };
export const useLock = create<LockState>()(persist(() => ({ ...OFF, autoLockMinutes: 5 }) as LockState, {
  name: "kite.lock",
  version: 1,
  migrate: (stored) => {
    const { hash, salt, biometrics, autoLockMinutes } = stored as { hash: string | null; salt: string; biometrics: boolean; autoLockMinutes: number };
    return { ...OFF, autoLockMinutes, ...(hash ? { on: true, kind: "old", biometrics, moving: { hash, salt } } : {}) };
  },
}));
export const useCodes = create<{ codes: Codes | null }>(() => ({ codes: null }));

/* ---------- open or locked ---------- */

const STAY = "kite.stayOpen";
/** Long enough for a page to load. Whatever comes later has to ask. */
const STAY_MS = 20_000;
function mayStay(): boolean {
  const since = Date.now() - Number(sessionStorage.getItem(STAY) ?? 0);
  sessionStorage.removeItem(STAY);
  return since >= 0 && since < STAY_MS;
}
const stay = mayStay();
/** Whether the lock screen is up right now. */
export const useLocked = create<{ locked: boolean }>(() => ({ locked: useLock.getState().on && !stay }));
export const unlock = () => useLocked.setState({ locked: false });
export const lockNow = () => void (useLock.getState().on && useLocked.setState({ locked: true }));

/** Accounts with the same group open with the same passcode. */
export const groupOf = (userId: string | undefined): string => (userId && useCodes.getState().codes?.own[userId] ? userId : "main");
/** The page is about to load again, and whoever is using Kite needn't enter the passcode for that. */
export const stayOpen = () => sessionStorage.setItem(STAY, String(Date.now()));
/** The same, if the next account opens with the passcode that was already entered. */
export function stayOpenFor(next: string | undefined, from = groupOf(activeAccount()?.userId)): void {
  if (useLocked.getState().locked || document.hidden || (useLock.getState().on && !useCodes.getState().codes)) return;
  if (from === groupOf(next)) stayOpen();
}
export function noteLast(): void {
  const now = activeAccount()?.userId;
  if (now && useLock.getState().on && groupOf(now) === "main") useLock.setState({ last: now });
}

const usable = () => listAccounts().filter((a) => !a.ended).map((a) => a.userId);
/** The account that the main passcode opens: the last one used of those without a passcode of their own. */
export function mainAccount(): string | undefined {
  const now = activeAccount()?.userId;
  if (now && groupOf(now) === "main") return now;
  const all = usable().filter((u) => groupOf(u) === "main");
  const { last } = useLock.getState();
  // With the main passcode every other one can be taken away, so it never leads nowhere.
  return last && all.includes(last) ? last : (all[0] ?? now);
}
const WANTED = "kite.wanted";
/** Someone tapped a notification for this account. */
export const want = (userId: string) => sessionStorage.setItem(WANTED, userId);
useLocked.subscribe((s, prev) => s.locked !== prev.locked && sessionStorage.removeItem(WANTED));
/** The account that Face ID opens. */
export function faceAccount(): string | undefined {
  const { opens } = useLock.getState();
  const chosen = opens && usable().includes(opens) ? opens : hasOwn() ? mainAccount() : activeAccount()?.userId;
  const wanted = sessionStorage.getItem(WANTED);
  return wanted && groupOf(wanted) === groupOf(chosen) ? wanted : chosen;
}
export const hasOwn = () => Object.keys(useCodes.getState().codes?.own ?? {}).length > 0;

/* ---------- stored ---------- */

const CODES = "kite.codes";
const TRIES = "kite.tries";

/**
 * Wrong passcodes, and when the last one was, by a clock that nobody can set. They count on after a restart. Expect a machine
 * to be guessing: it can close Kite, change the date, and use a passcode it knows in between.
 */
interface Tries { n: number; at: number }
const NONE: Tries = { n: 0, at: 0 };
/** For the screen: until when nobody may try again, by the ordinary clock. */
export const useTries = create<{ until: number }>(() => ({ until: 0 }));
/** After a day without a wrong one they no longer count, for someone who never enters the main passcode. */
const FORGIVEN_MS = 86_400_000;
/** From the fifth on, each wrong passcode doubles the wait, up to an hour. */
export const waitMs = (n: number) => (n < 5 ? 0 : Math.min(3600, 30 * 2 ** (n - 5)) * 1000);

export async function loadCodes(): Promise<Codes | null> {
  const { on, moving } = useLock.getState();
  // The Keychain outlives a deleted app, and a new one mustn't ask for a passcode from before.
  if (!on) {
    await Promise.all([secureStore.remove(CODES), secureStore.remove(TRIES)]);
    return null;
  }
  if (moving) {
    await secureStore.set(CODES, JSON.stringify({ salt: moving.salt, kind: "old", main: moving.hash, own: {} } satisfies Codes));
    useLock.setState({ moving: undefined });
  }
  const codes = await secureStore.get(CODES);
  if (!codes) {
    // Restored from a backup on another device. The accounts didn't come along either.
    useLock.setState(OFF);
    unlock();
    return null;
  }
  const known = JSON.parse(codes) as Codes;
  useCodes.setState({ codes: known });
  if (known.kind && known.kind !== useLock.getState().kind) useLock.setState({ kind: known.kind });
  await readTries();
  return useCodes.getState().codes;
}
/** What counts now, and shows on the screen how long to wait. */
async function readTries(): Promise<Tries & { left: number }> {
  const raw = await secureStore.get(TRIES);
  let tries = raw ? (JSON.parse(raw) as Tries) : NONE;
  const now = await clock();
  // The device started again, and its clock with it. So does the wait.
  if (now < tries.at) await secureStore.set(TRIES, JSON.stringify((tries = { ...tries, at: now })));
  if (tries.n && now - tries.at > FORGIVEN_MS) tries = NONE;
  const left = Math.max(0, waitMs(tries.n) - (now - tries.at));
  useTries.setState({ until: left ? Date.now() + left : 0 });
  return { ...tries, left };
}
async function store(codes: Codes, patch: Partial<LockState> = {}): Promise<void> {
  const all = { ...codes, kind: patch.kind ?? codes.kind ?? useLock.getState().kind };
  await secureStore.set(CODES, JSON.stringify(all));
  useCodes.setState({ codes: all });
  useLock.setState({ ...patch, kind: all.kind, on: true });
}
export async function turnOff(): Promise<void> {
  useLock.setState(OFF);
  useCodes.setState({ codes: null });
  useTries.setState({ until: 0 });
  unlock();
  await Promise.all([secureStore.remove(CODES), secureStore.remove(TRIES)]);
}

export async function hashPasscode(code: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 310_000 }, key, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/* ---------- asking ---------- */

export type Answer = { is: "wrong" } | { is: "main" } | { is: "own"; userId: string } | { is: "wipe" } | { is: "only"; userId: string; codes: Codes };
/** What a passcode is for. The one that opens Kite as usual comes first, so a mix-up never deletes anything. */
export function meaning(codes: Codes, hash: string): Answer {
  if (hash === codes.main) return { is: "main" };
  const own = Object.entries(codes.own).find(([, h]) => h === hash);
  if (own) return { is: "own", userId: own[0] };
  if (hash === codes.wipe) return { is: "wipe" };
  // From then on it's an ordinary passcode, and nothing shows that there were others.
  if (hash === codes.only?.hash) return { is: "only", userId: codes.only.userId, codes: { salt: codes.salt, kind: codes.kind, main: hash, own: {} } };
  return { is: "wrong" };
}
const kindOf = (code: string): Kind => (/^\d{6}$/.test(code) ? "six" : /^\d{4}$/.test(code) ? "four" : "text");

let asking: Promise<unknown> = Promise.resolve();
/** One at a time, or two attempts at once would count as one. */
export function ask(code: string): Promise<Answer> {
  const answer = asking.then(() => compare(code));
  asking = answer.catch(() => undefined);
  return answer;
}
async function compare(code: string): Promise<Answer> {
  const codes = useCodes.getState().codes ?? (await loadCodes());
  if (!codes) return { is: "main" };
  const { left, ...before } = await readTries();
  if (left) return { is: "wrong" };
  // Written down before Kite looks, so that closing it right away doesn't make the attempt free.
  await secureStore.set(TRIES, JSON.stringify({ n: before.n + 1, at: await clock() } satisfies Tries));
  const answer = meaning(codes, await hashPasscode(code, codes.salt));
  if (answer.is === "wrong") await readTries();
  // Whoever only knows the passcode of one account could otherwise go on guessing the others for ever.
  else if (answer.is === "own" && before.n) await secureStore.set(TRIES, JSON.stringify(before));
  else await secureStore.remove(TRIES);
  if (answer.is === "main" && useLock.getState().kind === "old") await store(codes, { kind: kindOf(code) });
  return answer;
}

/* ---------- changing ---------- */

/** Which passcode is being chosen. */
export type Slot = { for: "main" } | { for: "own"; userId: string } | { for: "wipe" } | { for: "only"; userId: string };
const without = (codes: Codes, slot: Slot): Codes => {
  const { [slot.for === "own" ? slot.userId : ""]: _gone, ...own } = codes.own;
  return { ...codes, own, ...(slot.for === "wipe" ? { wipe: undefined } : slot.for === "only" ? { only: undefined } : {}), ...(slot.for === "main" ? { main: "" } : {}) };
};
/** Another kind of main passcode makes the others impossible to enter. */
export const keepsOthers = (kind: Kind) => useLock.getState().kind === kind;
/** Whether Kite already uses the same one for something else. Nobody could tell then what it's for. */
export async function isTaken(slot: Slot, code: string, kind: Kind): Promise<boolean> {
  const { codes } = useCodes.getState();
  if (!codes || (slot.for === "main" && !keepsOthers(kind))) return false;
  return meaning(without(codes, slot), await hashPasscode(code, codes.salt)).is !== "wrong";
}
export async function setCode(slot: Slot, code: string, kind: Kind = useLock.getState().kind): Promise<void> {
  const now = useCodes.getState().codes;
  if (slot.for === "main" && !(now && keepsOthers(kind))) {
    const salt = crypto.randomUUID();
    return store({ salt, main: await hashPasscode(code, salt), own: {} }, { kind });
  }
  if (!now) throw new Error(tr`Set a passcode first`);
  const hash = await hashPasscode(code, now.salt);
  const rest = without(now, slot);
  await store(slot.for === "main" ? { ...rest, main: hash } : slot.for === "own" ? { ...rest, own: { ...rest.own, [slot.userId]: hash } }
    : slot.for === "wipe" ? { ...rest, wipe: hash } : { ...rest, only: { hash, userId: slot.userId } });
}
export async function dropCode(slot: Exclude<Slot, { for: "main" }>): Promise<void> {
  const { codes } = useCodes.getState();
  if (codes) await store(without(codes, slot));
}
/** After "delete everything but this account", its passcode is the only one. */
export const setAlone = (codes: Codes) => store(codes, { opens: null, last: undefined });

/**
 * An account is gone from the device, and so is whatever it opened with. The passcode that keeps only this account stays:
 * someone may be counting on it, and it still deletes all the others. After signing in again it keeps this one as before.
 */
export async function forgetLock(userId: string, others: number): Promise<void> {
  if (!useLock.getState().on) return;
  if (!others) return turnOff();
  if (useLock.getState().opens === userId) useLock.setState({ opens: null });
  const { codes } = useCodes.getState();
  if (codes?.own[userId]) await dropCode({ for: "own", userId });
}
