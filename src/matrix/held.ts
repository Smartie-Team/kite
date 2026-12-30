/**
 * Tuwunel takes every thread of a chat as read as soon as someone writes anything in that chat, although nobody has said so
 * with a receipt. So a thread the server suddenly counts less in stays unread here until there is a receipt, or an own
 * reply. It's written down, because after a restart the server's count is all there is.
 */
import type { Room } from "matrix-js-sdk";
import { hasReadBy, isMessageLike } from "./events";
import { isStray, ownReceipt, readEverywhere } from "./strays";

/** How many were unread, how many of them were mentions, the receipt there was at the time, and when the newest
 * message was that was here. */
interface Held { n: number; mentions: number; receipt?: string; newest?: number }
type Rooms = Record<string, Record<string, Held>>;
export const heldKey = (userId: string) => `kite.heldThreads.${userId}`;
const known = new Map<string, Rooms>();
function rooms(userId: string): Rooms {
  let all = known.get(userId);
  if (!all) {
    try {
      all = JSON.parse(localStorage.getItem(heldKey(userId)) ?? "{}") as Rooms;
    } catch {
      all = {};
    }
    known.set(userId, all);
  }
  return all;
}
function write(userId: string): void {
  const all = rooms(userId);
  if (Object.keys(all).length) localStorage.setItem(heldKey(userId), JSON.stringify(all));
  else localStorage.removeItem(heldKey(userId));
}
export function forgetHeld(userId: string): void {
  known.delete(userId);
  localStorage.removeItem(heldKey(userId));
}

/** The SDK keeps the receipts of a thread it hasn't made yet aside. */
function receiptOf(room: Room, threadId: string): string | undefined {
  const thread = room.getThread(threadId);
  if (thread) return ownReceipt(thread, room.myUserId)?.eventId;
  const aside = (room as unknown as { cachedThreadReadReceipts?: Map<string, { userId: string; eventId: string }[]> }).cachedThreadReadReceipts;
  return aside?.get(threadId)?.findLast((r) => r.userId === room.myUserId)?.eventId;
}

/** Replies after the last one that was read, or null when too little is loaded to tell. */
function repliesAfterRead(room: Room, threadId: string): number | null {
  const thread = room.getThread(threadId);
  if (!thread) return null;
  const me = room.myUserId;
  const receipt = ownReceipt(thread, me);
  const chatTs = readEverywhere(room, me).ts;
  const readTs = Math.max(chatTs, receipt?.data.ts ?? 0);
  const events = thread.liveTimeline.getEvents().filter((e) => e.getId() !== threadId);
  const newest = thread.replyToEvent;
  if (newest && newest.getId() !== threadId && !events.some((e) => e.getId() === newest.getId())) {
    return newest.getId() === receipt?.eventId || newest.getSender() === me || newest.getTs() <= readTs ? 0 : null;
  }
  if (!events.length) return null;
  const at = receipt ? events.findIndex((e) => e.getId() === receipt.eventId) : -1;
  const from = Math.max(at, events.findLastIndex((e) => hasReadBy(e, me)));
  const since = at < 0 ? readTs : chatTs;
  return events.slice(from + 1).filter((e) => e.getTs() > since && isMessageLike(e) && !e.isRedacted() && !isStray(e, thread)).length;
}

/** What's unread in a thread on top of the `counted` replies the server still knows about. */
export function heldUnread(room: Room, threadId: string, counted: number): number {
  const held = rooms(room.myUserId)[room.roomId]?.[threadId];
  if (!held) return 0;
  const after = repliesAfterRead(room, threadId);
  if (after === null) {
    // The server can say that nothing is unread before it says that the chat was read.
    const chatRead = !!held.newest && readEverywhere(room, room.myUserId).ts >= held.newest;
    return receiptOf(room, threadId) === held.receipt && !chatRead ? held.n : 0;
  }
  return Math.max(0, Math.min(held.n, after - counted));
}
export const heldMentions = (room: Room, threadId: string): number =>
  heldUnread(room, threadId, 0) ? (rooms(room.myUserId)[room.roomId]?.[threadId]?.mentions ?? 0) : 0;
export const heldThreads = (room: Room): string[] => Object.keys(rooms(room.myUserId)[room.roomId] ?? {});

export function hold(room: Room, threadId: string, n: number, mentions: number): void {
  const before = rooms(room.myUserId)[room.roomId]?.[threadId];
  const receipt = receiptOf(room, threadId);
  const newest = Math.max(0, ...[room.getLiveTimeline().getEvents().findLast(isMessageLike), room.getThread(threadId)?.replyToEvent].map((e) => e?.getTs() ?? 0));
  if (before?.n === n && before.mentions === mentions && before.receipt === receipt && before.newest === newest) return;
  (rooms(room.myUserId)[room.roomId] ??= {})[threadId] = { n, mentions, receipt, newest };
  write(room.myUserId);
}
export function release(room: Room, threadIds: string[] = heldThreads(room)): void {
  const all = rooms(room.myUserId);
  const here = all[room.roomId];
  const gone = here ? threadIds.filter((id) => here[id]) : [];
  if (!here || !gone.length) return;
  for (const id of gone) delete here[id];
  if (!Object.keys(here).length) delete all[room.roomId];
  write(room.myUserId);
}
