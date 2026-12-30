/**
 * Moving messages to another chat or thread. Matrix can't: a message belongs to its room for good, and an edit can't change
 * its thread. So each one is sent again in the new place, with who wrote it and when, and then deleted in the old one.
 */
import { tr } from "@/i18n";
import { retried } from "./unsent";
import { Direction, EventStatus, EventType, MatrixError, TimelineWindow, type MatrixEvent, type Room } from "matrix-js-sdk";
import { KEYS } from "@/config";
import { getClient } from "./client";
import { isCallEvent, isMessageLike, stripReplyFallback } from "./events";
import { threadRelation } from "./messages";
import { chatLink } from "./rooms";
import { loadMarks, marksOf, renameThread, setThreadDone } from "./threadMarks";

/** Where a moved message comes from, as told by whoever moved it. */
export interface Moved { user_id: string; name: string; ts: number }
export function movedFrom(content: Record<string, any>): Moved | null {
  const m = content[KEYS.moved] as Partial<Moved> | undefined;
  return m && typeof m.user_id === "string" && typeof m.ts === "number" ? { user_id: m.user_id, name: typeof m.name === "string" ? m.name : m.user_id, ts: m.ts } : null;
}

export interface MoveTarget {
  roomId: string;
  /** An existing thread, or "new" for one that the first message starts. Null for the chat itself. */
  thread: string | "new" | null;
}

const MOST = 200;
const sendable = (ev: MatrixEvent) => [EventType.RoomMessage, EventType.Sticker].includes(ev.getType() as EventType) && !ev.isRedacted() && !ev.isDecryptionFailure() && !ev.isSending() && !isCallEvent(ev);
const mayDelete = (room: Room, ev: MatrixEvent) => ev.getSender() === room.myUserId || room.currentState.maySendRedactionForEvent(ev, room.myUserId);
/** Polls would lose their votes and live locations their updates, so those stay where they are. */
export const canMove = (room: Room, events: MatrixEvent[]) => events.length > 0 && events.every((e) => sendable(e) && mayDelete(room, e));

/** Every reply in a message's thread, oldest first. */
async function repliesTo(room: Room, root: MatrixEvent): Promise<MatrixEvent[]> {
  const id = root.getId()!;
  if (!root.isThreadRoot && !root.getThread()) return [];
  const thread = room.getThread(id) ?? room.createThread(id, root, [], true);
  const w = new TimelineWindow(getClient(), thread.timelineSet, { windowLimit: MOST * 3 });
  await w.load(undefined, 50);
  while (w.canPaginate(Direction.Backward) && w.getEvents().length < MOST * 2) if (!(await w.paginate(Direction.Backward, 50))) break;
  const events = w.getEvents().filter((e) => e.getId() !== id && isMessageLike(e) && !e.isRedacted());
  await Promise.all(events.map((e) => getClient().decryptEventIfNeeded(e)));
  return events;
}

/** Everything that has to go along: the messages themselves and the replies in their threads. */
export async function gather(room: Room, events: MatrixEvent[], fromThread: boolean): Promise<{ root: MatrixEvent; replies: MatrixEvent[] }[]> {
  const parts = [];
  for (const root of [...events].sort((a, b) => a.getTs() - b.getTs())) parts.push({ root, replies: fromThread ? [] : await repliesTo(room, root) });
  const replies = parts.flatMap((p) => p.replies);
  if (replies.some((e) => !sendable(e))) throw new Error(tr`A thread of these messages has something that can't be moved, such as a poll or a message this device can't read`);
  if (replies.some((e) => !mayDelete(room, e))) throw new Error(tr`Other people replied in these threads. Only a moderator can move their replies.`);
  if (parts.length + replies.length > MOST) throw new Error(tr`That's more than ${MOST} messages. Move fewer at a time.`);
  return parts;
}

/**
 * Servers limit how much one person sends in a while, so a long move waits for its turn. Every try is the same event, so
 * the server never takes it twice. If it can't be delivered, nothing stays behind that could be sent later by mistake.
 */
async function deliver(room: Room, send: (txnId: string) => Promise<{ event_id: string }>): Promise<string> {
  const client = getClient();
  const txn = client.makeTxnId();
  retried.add(txn);
  let next = () => send(txn);
  for (let tries = 0; ; tries++) {
    try {
      const { event_id } = await next();
      retried.delete(txn);
      return event_id;
    } catch (e) {
      const pending = room.getEventForTxnId(txn);
      if (pending && e instanceof MatrixError && e.isRateLimitError() && tries < 8) {
        await new Promise((r) => setTimeout(r, Math.min(e.getRetryAfterMs() ?? 2000, 30_000) + 200));
        next = () => client.resendEvent(pending, room);
        continue;
      }
      if (pending?.status === EventStatus.NOT_SENT) client.cancelPendingEvent(pending);
      retried.delete(txn);
      throw e;
    }
  }
}

export class MoveStopped extends Error {
  constructor(readonly moved: number, readonly total: number, cause: unknown) {
    super(tr`Moved ${moved} of ${total}. The rest is still in its old place. ${cause instanceof Error ? cause.message : ""}`.trim());
  }
}

/** Moves the messages, oldest first, and returns the first one in its new place. */
export async function moveMessages(room: Room, events: MatrixEvent[], to: MoveTarget, o: { fromThread: string | null; note: boolean; onProgress?: (done: number, total: number) => void }): Promise<{ first: string; thread: string | null }> {
  const client = getClient();
  const here = to.roomId === room.roomId;
  const parts = await gather(room, events, !!o.fromThread);
  /** Old ids to new ones, so answers keep pointing at the message they answer. */
  const ids = new Map<string, string>();
  let thread = to.thread === "new" ? null : to.thread;
  let done = 0;

  // In the same chat the first message can stay and simply become the start of the thread.
  const stays = here && to.thread === "new" && !o.fromThread ? parts[0]!.root : null;
  const total = parts.reduce((n, p) => n + 1 + p.replies.length, 0) - (stays ? 1 + parts[0]!.replies.length : 0);

  const move = async (ev: MatrixEvent, threadId: string | null) => {
    const id = ev.getId()!;
    const { "m.relates_to": relates, "m.new_content": _new, "m.mentions": _m, ...content } = ev.getContent();
    if (typeof content.body === "string") content.body = stripReplyFallback(content.body);
    if (typeof content.formatted_body === "string") content.formatted_body = content.formatted_body.replace(/<mx-reply>[\s\S]*?<\/mx-reply>/gi, "");
    const sender = ev.getSender()!;
    content[KEYS.moved] = movedFrom(content) ?? { user_id: sender, name: room.getMember(sender)?.rawDisplayName ?? sender, ts: ev.getTs() };
    // What a reply answers comes along if it moves too, or if it's in the same chat.
    const answered = relates?.is_falling_back ? undefined : (relates?.["m.in_reply_to"]?.event_id as string | undefined);
    const target = answered && (ids.get(answered) ?? (here ? answered : undefined));
    const relation = threadId ? threadRelation(to.roomId, threadId, target) : target ? { "m.in_reply_to": { event_id: target } } : undefined;
    // The SDK only starts a thread for replies from others, so our own first one needs it to be there already.
    const there = client.getRoom(to.roomId)!;
    if (threadId && !there.getThread(threadId)) there.createThread(threadId, there.findEventById(threadId), [], false);
    const out = { ...content, "m.mentions": {}, ...(relation ? { "m.relates_to": relation } : {}) };
    const event_id = await deliver(there, (txn) => client.sendEvent(to.roomId, threadId, ev.getType() as never, out as never, txn));
    ids.set(id, event_id);
    // Only once the copy has arrived.
    await deliver(room, (txn) => client.redactEvent(room.roomId, id, txn, { reason: "Moved" }));
    o.onProgress?.(++done, total);
    return event_id;
  };

  try {
    for (const { root, replies } of parts) {
      if (root === stays) {
        thread = root.getId()!;
        continue;
      }
      await loadMarks(room.roomId, root.getId()!);
      const marks = marksOf(room, root);
      const id = await move(root, thread);
      if (to.thread === "new") thread ??= id;
      // Its replies follow into the thread it's now in, or start one under it again.
      for (const r of replies) await move(r, thread ?? id);
      // Still a thread of its own, so it keeps its name and stays done.
      const there = client.getRoom(to.roomId)!;
      const start = !to.thread && replies.length ? (there.findEventById(id) ?? there.getThread(id)?.rootEvent) : null;
      if (start && marks.name) await renameThread(there, start, marks.name).catch(() => undefined);
      if (start && marks.done) await setThreadDone(there, start, true).catch(() => undefined);
    }
  } catch (e) {
    throw new MoveStopped(done, total, e);
  }
  const first = stays?.getId() ?? ids.get(parts[0]!.root.getId()!)!;
  if (o.note && done) {
    const link = chatLink(client.getRoom(to.roomId)!, thread ?? first);
    const what = done === 1 ? "A message was moved to" : `${done} messages were moved to`;
    const where = here ? (thread ? "a thread" : "the main chat") : "another chat";
    // The name of the other chat isn't said: not everyone here may know about it.
    await client.sendEvent(room.roomId, null, EventType.RoomMessage, {
      msgtype: "m.notice", body: `${what} ${where}: ${link}`, format: "org.matrix.custom.html", formatted_body: `${what} <a href="${link}">${where}</a>`, "m.mentions": {},
      ...(o.fromThread ? { "m.relates_to": threadRelation(room.roomId, o.fromThread) } : {}),
    } as never).catch(() => undefined);
  }
  return { first, thread };
}
