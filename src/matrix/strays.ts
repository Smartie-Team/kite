/**
 * Answers to a threaded message that don't say they belong to the thread. Some apps and bots send them.
 * The SDK shows them in the thread, but to the server they are messages in the chat, so it counts them there and only
 * takes them as read with a receipt for the chat. Without help such a chat would stay unread for good.
 */
import { ReceiptType, type MatrixClient, type MatrixEvent, type Room, type Thread } from "matrix-js-sdk";
import { getSettings } from "@/settings";
import { hasReadBy, isMessageLike } from "./events";

const seen = new WeakMap<Room, Set<string>>();
export const isStray = (ev: MatrixEvent, thread: Thread) => ev.getId() !== thread.id && !ev.isRelation() && !ev.isRedacted() && !ev.isSending() && isMessageLike(ev);

type Receipts = Pick<Room, "getReadReceiptForUserId">;
type Receipt = NonNullable<ReturnType<Room["getReadReceiptForUserId"]>>;
/** The SDK only looks for public receipts unless told otherwise. With read receipts switched off, one's own are private. */
export function ownReceipt(where: Receipts, me: string, real = false): Receipt | null {
  const [shown, hidden] = [ReceiptType.Read, ReceiptType.ReadPrivate].map((type) => where.getReadReceiptForUserId(me, real, type));
  return shown && hidden ? (hidden.data.ts > shown.data.ts ? hidden : shown) : (shown ?? hidden ?? null);
}

/**
 * The message that was read last. After a gap it may not be on this device, and then the SDK acts as if there were no receipt
 * at all, so nothing counted as new.
 */
export const lastRead = (room: Room, me: string): string | null => room.getEventReadUpTo(me) ?? ownReceipt(room, me)?.eventId ?? null;
/**
 * Everything written up to this time has been read in the chat. The SDK sticks to an older receipt it made up itself
 * when the server's is on a message it didn't know at the time, so the later of the two counts.
 */
export function readTs(room: Room, me: string): number {
  const id = lastRead(room, me);
  const real = ownReceipt(room, me, true);
  return Math.max((id && room.findEventById(id)?.getTs()) || 0, real ? (room.findEventById(real.eventId)?.getTs() ?? real.data.ts) : 0) || Infinity;
}
/** The last of these events that has been read, or -1. The receipt itself may be on a message in a thread. */
export function readIndex(room: Room, me: string, events: MatrixEvent[]): number {
  const at = (id?: string | null) => (id ? events.findIndex((e) => e.getId() === id) : -1);
  const id = lastRead(room, me);
  const real = ownReceipt(room, me, true)?.eventId;
  const i = Math.max(at(id), at(real));
  if (!id || (at(id) >= 0 && (!real || at(real) >= 0))) return i;
  const ts = readTs(room, me);
  return Math.max(i, events.findLastIndex((e) => e.getTs() <= ts));
}

/** Those the server still counts, oldest first. */
export function straysAfterRead(room: Room, me: string, threadId?: string): MatrixEvent[] {
  const found: MatrixEvent[] = [];
  let ts: number | undefined;
  for (const thread of room.getThreads()) {
    if (threadId && thread.id !== threadId) continue;
    for (const ev of thread.liveTimeline.getEvents()) {
      if (ev.getSender() !== me && isStray(ev, thread) && ev.getTs() > (ts ??= readTs(room, me))) found.push(ev);
    }
  }
  return found.sort((a, b) => a.getTs() - b.getTs());
}
export const unseenStrays = (room: Room, me: string, threadId?: string): number =>
  straysAfterRead(room, me, threadId).filter((e) => !seen.get(room)?.has(e.getId()!)).length;

/** Someone has looked at a thread down to this message. */
export function sawStrays(room: Room, thread: Thread, upTo: MatrixEvent): void {
  const ids = seen.get(room) ?? new Set<string>();
  for (const ev of thread.liveTimeline.getEvents()) if (isStray(ev, thread) && ev.getTs() <= upTo.getTs()) ids.add(ev.getId()!);
  seen.set(room, ids);
}

/** Tells the server about those that were seen, as soon as that doesn't cover something unread in the chat itself. */
export async function settleStrays(client: MatrixClient, room: Room, unreadInChat: number): Promise<void> {
  if (unreadInChat) return;
  let last: MatrixEvent | undefined;
  for (const ev of straysAfterRead(room, client.getSafeUserId())) {
    if (!seen.get(room)?.has(ev.getId()!)) break;
    last = ev;
  }
  if (last) await client.sendReadReceipt(last, getSettings().sendReadReceipts ? ReceiptType.Read : ReceiptType.ReadPrivate);
}

/**
 * A receipt that names no thread is for the whole chat, threads included. It says when it was sent, which is later than what
 * was read, so the message it's on tells more. `known` is whether that message is here.
 */
export function readEverywhere(room: Room, me: string): { ts: number; known: boolean } {
  const receipt = ownReceipt(room, me, true);
  const ev = receipt && !receipt.data.thread_id ? room.findEventById(receipt.eventId) : undefined;
  return { ts: ev?.getTs() ?? room.getLastUnthreadedReceiptFor(me)?.ts ?? 0, known: !!ev };
}

/**
 * The replies someone hasn't read, going by receipts and own replies instead of what the server counts: that count is lost
 * with any receipt, and has things in it that nobody sees. Undefined if `events` don't reach back to where reading stopped.
 */
export function unreadReplies(room: Room, threadId: string, events: MatrixEvent[]): MatrixEvent[] | undefined {
  const thread = room.getThread(threadId);
  const me = room.myUserId;
  const receipts = thread ? [ownReceipt(thread, me), ownReceipt(thread, me, true)].filter((r) => r !== null) : [];
  const { ts: chatTs, known } = readEverywhere(room, me);
  if (!thread || (!receipts.length && !known)) return undefined;
  const last = (is: (e: MatrixEvent) => boolean) => events.findLastIndex(is);
  const sent = Math.max(0, ...receipts.map((r) => r.data.ts));
  const from = Math.max(
    ...receipts.map((r) => last((e) => e.getId() === r.eventId)),
    // Own replies count as well, unless a receipt that's newer is on something that isn't here.
    last((e) => hasReadBy(e, me) && !e.isSending() && (e.getTs() >= sent || receipts.some((r) => events.some((x) => x.getId() === r.eventId)))),
    chatTs ? last((e) => e.getTs() <= chatTs) : -1,
  );
  if (from < 0) return undefined;
  const chatRead = readTs(room, me);
  const done = (e: MatrixEvent) => isStray(e, thread) && (e.getTs() <= chatRead || !!seen.get(room)?.has(e.getId()!));
  return events.slice(from + 1).filter((e) => e.getSender() !== me && e.getId() !== threadId && isMessageLike(e) && !e.isRedacted() && !done(e));
}

/** For the receipt of a thread: its last message that says it belongs there. */
export const lastThreaded = (thread: Thread, from: MatrixEvent): MatrixEvent | null => {
  const events = thread.liveTimeline.getEvents();
  for (let i = events.findIndex((e) => e.getId() === from.getId()); i >= 0; i--) if (!isStray(events[i]!, thread)) return events[i]!;
  return null;
};

/** The newest answer in a thread, strays included. */
export function lastReply(thread: Thread): MatrixEvent | null {
  const known = thread.replyToEvent ?? null;
  const events = thread.liveTimeline.getEvents();
  for (let i = events.length - 1; i >= 0 && events[i]!.getTs() > (known?.getTs() ?? 0); i--) if (isStray(events[i]!, thread)) return events[i]!;
  return known;
}
