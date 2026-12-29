import { create } from "zustand";
import { platform, secureStore, setBadge } from "@/platform";
import { listAccounts, pushTag } from "./session";

/**
 * Only one account runs at a time, but the icon counts for all of them. Each one's last known number is in the iPhone's
 * keychain, under its push tag, because the notification extension changes it too while Kite is closed (ios/App/Notify).
 * Elsewhere no pushes arrive for the other accounts, so nobody knows their numbers and only the account in use counts.
 */
const name = (tag: string) => `kite.count.${tag}`;
const canKnow = platform === "ios";

export const useOtherCounts = create<{ counts: Record<string, number> }>(() => ({ counts: {} }));
const others = () => Object.values(useOtherCounts.getState().counts).reduce((a, b) => a + b, 0);

let own = { userId: "", n: 0, changedAt: 0 };
let shown = -1;
function show(force = false): void {
  const all = own.n + others();
  if (force || all !== shown) void setBadge((shown = all));
}

export function countOwn(userId: string, n: number): void {
  if (own.userId === userId && own.n === n) return show();
  // The first number after a start is no change.
  own = { userId, n, changedAt: own.userId === userId ? Date.now() : 0 };
  if (canKnow) void secureStore.set(name(pushTag(userId)), String(n)).catch((e: unknown) => console.warn("Could not save the count", e));
  show();
}

/** The extension may have written new ones. */
export async function readOtherCounts(userId: string): Promise<void> {
  if (!canKnow) return;
  const rest = listAccounts().filter((a) => a.userId !== userId && !a.ended && a.pushTag);
  const counts = await Promise.all(rest.map(async (a) => [a.userId, Number(await secureStore.get(name(a.pushTag!)).catch(() => 0)) || 0] as const));
  useOtherCounts.setState({ counts: Object.fromEntries(counts.filter(([, n]) => n > 0)) });
  // iOS may have put one account's number on the icon by itself.
  show(true);
}

/** After something was read elsewhere, a push brings the new number, but not whose it is. */
export function whoseCount(left: number, mine: { n: number; changedAt: number }, rest: Record<string, number>, now: number): string | null {
  const ids = Object.keys(rest);
  // The account in use has just heard from its own server. If that changed its number, the push was about it.
  if (ids.length !== 1 || (mine.n === left && now - mine.changedAt < 60_000)) return null;
  return rest[ids[0]!]! > left ? ids[0]! : null;
}
export async function countArrived(userId: string, left?: number): Promise<void> {
  await readOtherCounts(userId);
  if (left === undefined) return;
  const { counts } = useOtherCounts.getState();
  const whose = whoseCount(left, own, counts, Date.now());
  const tag = whose && listAccounts().find((a) => a.userId === whose)?.pushTag;
  if (!tag) return;
  await secureStore.set(name(tag), String(left));
  await readOtherCounts(userId);
}

export async function forgetCount(userId: string): Promise<void> {
  const tag = listAccounts().find((a) => a.userId === userId)?.pushTag;
  if (canKnow && tag) await secureStore.remove(name(tag));
}
/** When an account closes, the others' numbers stay on the icon. */
export const showOthersOnly = () => void setBadge((shown = others()));
