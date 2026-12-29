import { caughtUp, enter, note } from "./rounds";

/**
 * Keeps the long request for news alive. After iOS froze the app, or the network changed, that request can wait for an
 * answer that never comes, and the SDK gives it almost two minutes. Until then nothing new arrives: no messages, and no
 * chat that was just created. Here a dead request is swapped for a fresh one without the SDK noticing.
 */
const polls = new Set<() => void>();
let halted = false;
let onDoubt: () => void = () => undefined;

/** Asks the server again now instead of trusting the request that's waiting. */
export const revivePolls = () => polls.forEach((again) => again());

/** A check that's out for this long is cut short when another request gets through. */
const HOPE_MS = 5000;
const checking = new Map<() => void, number>();
/**
 * Something else has just been answered, so the server can be reached. A check that began before may hang in a connection
 * that died, with a VPN that was reconnecting for example, and would hold up all news for up to a minute.
 */
function reached(): void {
  for (const [again, since] of checking) if (Date.now() - since > HOPE_MS) again();
}
/** Called when the server owes an answer, so the title can say that Kite isn't up to date. */
export const whenInDoubt = (f: () => void) => (onDoubt = f);
/**
 * Stops asking for news, for good. Asking again tells the server that the last answer is safe with us, and it then
 * forgets the encryption keys in it. While the device can't store anything, that would lose messages forever.
 */
export function haltPolls(): void {
  halted = true;
  revivePolls();
}
const never = new Promise<never>(() => undefined);

/**
 * What someone sends comes back as news at once. If it doesn't, the request that waits for news is dead, although others
 * get through. That happens when the network changes while the app is open.
 */
const ECHO_MS = 3000;
let answeredAt = 0;
let waiting = false;
/** `at` is when it was sent, because the news can be quicker than the answer. */
function sentSomething(at: number): void {
  setTimeout(() => answeredAt < at && waiting && revivePolls(), ECHO_MS);
}

/** How long past its own deadline an answer may take before the request counts as dead. */
const LATE_MS = 12_000;
/** A check has nothing to wait for. A server that really is slow gets more time with each one. */
const CHECK_MS = [15_000, 30_000, 60_000];

/** Coming back tells us so in several ways at once. One new request is enough for all of them. */
const JUST_MS = 1000;
/** Renewing the session has no deadline in the SDK, and every other request waits for it. */
const RENEW_MS = 45_000;

/** Ends when it's told to, even if the request itself doesn't. A request that the device froze doesn't always react to being cancelled. */
function orCancelled<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new DOMException("Aborted", "AbortError"));
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject);
  });
}

export const fetchWithLivePolls: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const wait = Number(url.searchParams.get("timeout"));
  const sync = /\/sync$/.test(url.pathname);
  if (!sync || !url.searchParams.has("since")) {
    // The first one after signing in has no deadline of ours. It can take minutes.
    if (sync) enter("first");
    const at = Date.now();
    const renewal = /grant_type=refresh_token/.test(String(init?.body ?? ""));
    const res = await (renewal ? orCancelled(fetch(input, init), AbortSignal.timeout(RENEW_MS)) : fetch(input, init));
    reached();
    if (res.ok && /\/send\/[^/]+\/[^/]+$/.test(url.pathname)) sentSomething(at);
    return res;
  }
  if (halted) return never;
  enter("asking");
  // Only what the server says from now on shows what happened while Kite was away, so it's asked to answer at once, news or not.
  let check = !caughtUp();
  let late = 0;
  for (;;) {
    if (halted) return never;
    const own = new AbortController();
    const at = Date.now();
    let revived = false;
    const again = () => ((revived = true), own.abort());
    const poke = () => (halted || !check || Date.now() - at > JUST_MS) && again();
    const giveUp = () => own.abort();
    init?.signal?.addEventListener("abort", giveUp);
    if (init?.signal?.aborted) giveUp();
    polls.add(poke);
    if (check) checking.set(again, at), url.searchParams.set("timeout", "0");
    // Only time that ran out makes it more patient. Coming back three times doesn't.
    const overdue = setTimeout(() => ((late += check ? 1 : 0), note("no answer", Date.now() - at), again()), check ? CHECK_MS[Math.min(late, CHECK_MS.length - 1)] : wait + LATE_MS);
    const doubt = check ? setTimeout(onDoubt, late ? 0 : 1500) : undefined;
    waiting = true;
    try {
      const { res, body } = await orCancelled((async () => {
        const res = await fetch(check ? url : input, { ...init, signal: own.signal });
        // The rest of the answer can get stuck as well, so it's read here.
        return { res, body: await res.arrayBuffer() };
      })(), own.signal);
      if (halted) return never;
      answeredAt = Date.now();
      enter(res.ok ? "working" : "idle", at);
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch (e) {
      if (!revived || init?.signal?.aborted) {
        enter("idle");
        throw e;
      }
      check = true;
    } finally {
      waiting = false;
      clearTimeout(overdue);
      clearTimeout(doubt);
      polls.delete(poke);
      checking.delete(again);
      init?.signal?.removeEventListener("abort", giveUp);
    }
  }
};
