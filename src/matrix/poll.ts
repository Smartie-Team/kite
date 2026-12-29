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

/** When the SDK got the answer it's still working on. It asks again only once it's done with the last one. */
let working: number | null = null;
export const workingFor = () => (working === null ? 0 : Date.now() - working);
/** After the device was asleep, the time that passed means nothing. */
export const woke = () => void (working &&= Date.now());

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
/** `at` is when it was sent, because the news can be quicker than the answer. */
function sentSomething(at: number): void {
  setTimeout(() => answeredAt < at && working === null && revivePolls(), ECHO_MS);
}

/** How long past its own deadline an answer may take before the request counts as dead. */
const LATE_MS = 12_000;
/** A check has nothing to wait for. A server that really is slow gets more time with each one. */
const CHECK_MS = [15_000, 30_000, 60_000];

export const fetchWithLivePolls: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const wait = Number(url.searchParams.get("timeout"));
  const sync = /\/sync$/.test(url.pathname);
  // Also for the first one after signing in, or an answer the last account never finished would count against it.
  if (sync) working = null;
  if (!sync || !url.searchParams.has("since")) {
    const at = Date.now();
    const res = await fetch(input, init);
    reached();
    if (res.ok && /\/send\/[^/]+\/[^/]+$/.test(url.pathname)) sentSomething(at);
    return res;
  }
  for (let checks = 0; ; checks++) {
    if (halted) return never;
    const own = new AbortController();
    let revived = false;
    const again = () => ((revived = true), own.abort());
    const giveUp = () => own.abort();
    init?.signal?.addEventListener("abort", giveUp);
    if (init?.signal?.aborted) giveUp();
    polls.add(again);
    if (checks) checking.set(again, Date.now());
    // After a doubt the server is asked to answer at once, news or not. That shows whether it can be reached at all.
    if (checks) url.searchParams.set("timeout", "0");
    const late = checks ? setTimeout(again, CHECK_MS[Math.min(checks, CHECK_MS.length) - 1]) : wait > 0 ? setTimeout(again, wait + LATE_MS) : undefined;
    const doubt = checks ? setTimeout(onDoubt, checks > 1 ? 0 : 1500) : undefined;
    try {
      const res = await fetch(checks ? url : input, { ...init, signal: own.signal });
      // The rest of the answer can get stuck as well, so it's read here.
      const body = await res.arrayBuffer();
      if (halted) return never;
      if (res.ok) working = answeredAt = Date.now();
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch (e) {
      if (!revived || init?.signal?.aborted) throw e;
    } finally {
      clearTimeout(late);
      clearTimeout(doubt);
      polls.delete(again);
      checking.delete(again);
      init?.signal?.removeEventListener("abort", giveUp);
    }
  }
};
