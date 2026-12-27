/**
 * What someone just changed about a chat, shown before the server has confirmed it: a pin, a mute, a chat they left.
 * If the server refuses, the chat goes back to how it was.
 */
import { bump } from "./hub";
import type { Chat } from "./rooms";

/** `null` means the chat is gone. */
type Change = Partial<Chat> | null;
interface Hope { change: Change; confirmed: boolean; ts?: number }
const hopes = new Map<string, Hope[]>();
/** The answer comes a moment before the change arrives through sync. Past this, the server's version counts. */
const HOPE_MS = 4000;

/** `ts` is the chat's newest message at the time. Give it when a newer message makes the change out of date, like reading. */
export async function atOnce(roomId: string, change: Change, run: () => Promise<unknown>, ts?: number): Promise<void> {
  const hope: Hope = { change, confirmed: false, ts };
  // The last word counts: pin, unpin, pin.
  const older = (hopes.get(roomId) ?? []).filter((h) => change && h.change && !Object.keys(change).some((k) => k in h.change!));
  hopes.set(roomId, [...older, hope]);
  const drop = () => {
    const rest = (hopes.get(roomId) ?? []).filter((h) => h !== hope);
    if (rest.length) hopes.set(roomId, rest);
    else hopes.delete(roomId);
    bump(roomId);
  };
  bump(roomId);
  try {
    await run();
    hope.confirmed = true;
    bump(roomId);
    setTimeout(drop, HOPE_MS);
  } catch (e) {
    drop();
    throw e;
  }
}

/** Someone came back to a chat they had just left. */
export const forgetHopes = (roomId: string) => void hopes.delete(roomId);

/** Lays what's hoped for over what the server says, and forgets it once both agree. */
export function withHopes(real: Chat | null, roomId: string): Chat | null {
  const list = hopes.get(roomId);
  if (!list || !real) return real;
  const open = list.filter((h) => !(h.ts !== undefined && real.ts > h.ts) && !(h.confirmed && h.change && Object.entries(h.change).every(([k, v]) => real[k as keyof Chat] === v)));
  if (open.length !== list.length) hopes.set(roomId, open);
  return open.some((h) => !h.change) ? null : (Object.assign({}, real, ...open.map((h) => h.change)) as Chat);
}
