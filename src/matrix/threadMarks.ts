/**
 * Names of threads and which ones are done. Each is an event that points at the message the thread starts from.
 *
 * New ones come with sync. For a thread seen for the first time, and after a gap in the sync, the server is asked. What it
 * said stays on the device as the server sent it, so in encrypted chats nothing readable is written down.
 */
import { ClientEvent, Direction, EventStatus, EventType, MatrixError, MatrixEvent, PushRuleKind, RoomEvent, type EventTimelineSet, type MatrixClient, type Room } from "matrix-js-sdk";
import { useEffect } from "react";
import { getClient } from "./client";
import { bump, useRoomTick } from "./hub";
import { threadMarksKey } from "./session";
import { DONE_TYPES, LONGEST_NAME, MARK_TYPES, markType, mayName, NAME_TYPES, readMarks, type ThreadMarks } from "./threadRules";

interface Known {
  /** Oldest first, for each type by itself. */
  events: MatrixEvent[];
  /** The server was asked, and nothing was missed since. */
  asked: boolean;
}
const NONE: ThreadMarks = { name: "", done: null };
const KEPT = 600;
const AT_ONCE = 4;
const RETRY_MS = 60_000;

let known = new Map<string, Known>();
/** Shown before the server has confirmed them. */
const pending = new Map<string, Partial<ThreadMarks>>();
/** Written here a moment ago. The server's own copy takes their place. */
const own = new WeakSet<MatrixEvent>();
const waiting = new Map<string, Promise<void>>();
const failedAt = new Map<string, number>();
const keyOf = (roomId: string, rootId: string) => `${roomId}|${rootId}`;

function entry(key: string): Known {
  let k = known.get(key);
  if (!k) known.set(key, (k = { events: [], asked: false }));
  return k;
}

/* ---------- on the device ---------- */

let saving: ReturnType<typeof setTimeout> | undefined;
function save(client: MatrixClient): void {
  clearTimeout(saving);
  saving = setTimeout(() => {
    const list = [...known].filter(([, k]) => k.asked).slice(-KEPT).map(([key, k]) => [key, k.events.filter((e) => !own.has(e) && !e.isRedacted()).slice(-6).map((e) => e.event)]);
    try {
      localStorage.setItem(threadMarksKey(client.getSafeUserId()), JSON.stringify(list));
    } catch (e) {
      console.warn("Could not keep thread names", e); // They're asked for again next time.
    }
  }, 500);
}
function restore(client: MatrixClient): void {
  known = new Map();
  try {
    const toEvent = client.getEventMapper({ preventReEmit: true });
    for (const [key, events] of JSON.parse(localStorage.getItem(threadMarksKey(client.getSafeUserId())) ?? "[]") as [string, object[]][]) {
      known.set(key, { asked: true, events: events.map((e) => toEvent(e as never)) });
    }
  } catch {
    known = new Map();
  }
}

/* ---------- from the server ---------- */

async function read(client: MatrixClient, ev: MatrixEvent): Promise<void> {
  await client.decryptEventIfNeeded(ev).catch(() => undefined);
}

/** One that has just arrived, so it's the newest of its type. */
function arrived(client: MatrixClient, ev: MatrixEvent): void {
  const roomId = ev.getRoomId();
  const rootId = ev.getRelation()?.event_id;
  if (!roomId || !rootId || !markType(ev) || ev.isRedacted()) return;
  const k = entry(keyOf(roomId, rootId));
  const at = k.events.findIndex((e) => e.getId() === ev.getId());
  if (at < 0) k.events.push(ev);
  void read(client, ev).then(() => {
    const now = k.events.findIndex((e) => e.getId() === ev.getId());
    if (at >= 0 && now >= 0 && !ev.isDecryptionFailure()) k.events[now] = ev;
    bump(roomId);
    save(client);
  });
}

async function fetchMarks(client: MatrixClient, roomId: string, rootId: string): Promise<void> {
  const k = entry(keyOf(roomId, rootId));
  const before = new Set(k.events);
  const toEvent = client.getEventMapper({ decrypt: false, preventReEmit: true });
  const lists = await Promise.all(MARK_TYPES.map((type) => client.fetchRelations(roomId, rootId, type, null, { dir: Direction.Backward, limit: 20 }).then((r) => r.chunk, (e: unknown) => {
    // The message is gone or this server doesn't tell. Asking again won't help.
    if (e instanceof MatrixError && (e.httpStatus === 404 || e.httpStatus === 403 || e.httpStatus === 400)) return [];
    throw e;
  })));
  const fetched = lists.flatMap((chunk) => chunk.map((raw) => toEvent({ ...raw, room_id: roomId } as never)).reverse());
  await Promise.all(fetched.map((e) => read(client, e)));
  const ids = new Set(fetched.map((e) => e.getId()));
  // Whatever came in with sync while we were asking is newer than the answer.
  k.events = [...fetched, ...k.events.filter((e) => !before.has(e) && !ids.has(e.getId()))];
  k.asked = true;
}

const queue: (() => Promise<void>)[] = [];
let running = 0;
function next(): void {
  while (running < AT_ONCE && queue.length) {
    running++;
    void queue.shift()!().finally(() => (running--, next()));
  }
}
/** Makes sure the marks of a thread are known. Asks the server at most once, however often it's called. */
export function loadMarks(roomId: string, rootId: string): Promise<void> {
  const key = keyOf(roomId, rootId);
  if (known.get(key)?.asked || !rootId.startsWith("$") || Date.now() - (failedAt.get(key) ?? 0) < RETRY_MS) return Promise.resolve();
  let p = waiting.get(key);
  if (!p) {
    const client = getClient();
    p = new Promise((resolve) => {
      queue.push(() => fetchMarks(client, roomId, rootId)
        .then(() => (failedAt.delete(key), bump(roomId), save(client)), () => void failedAt.set(key, Date.now()))
        .finally(() => (waiting.delete(key), resolve())));
    });
    waiting.set(key, p);
    next();
  }
  return p;
}

/* ---------- for the screens ---------- */

export function marksOf(room: Room, root: MatrixEvent | null | undefined): ThreadMarks {
  const id = root?.getId();
  if (!id) return NONE;
  const key = keyOf(room.roomId, id);
  const events = known.get(key)?.events;
  const soon = pending.get(key);
  if (!events?.length && !soon) return NONE;
  return { ...(events?.length ? readMarks(events, room, root!.getSender()) : NONE), ...soon };
}
export function useThreadMarks(room: Room, root: MatrixEvent | null | undefined): ThreadMarks {
  const tick = useRoomTick(room.roomId);
  const id = root?.getId();
  // Also after a gap in the sync, when what we know may be out of date.
  useEffect(() => void (id && loadMarks(room.roomId, id)), [room, id, tick]);
  return marksOf(room, root);
}

/* ---------- changing them ---------- */

export const canRenameThread = (room: Room, root: MatrixEvent) => room.maySendMessage() && mayName(room, root.getSender(), room.myUserId);
/** Like in Zulip, closing a topic is for everyone who takes part. */
export const canMarkDone = (room: Room) => room.maySendMessage();

async function change(room: Room, root: MatrixEvent, type: string, content: object, soon: Partial<ThreadMarks>): Promise<void> {
  const client = getClient();
  const rootId = root.getId()!;
  const key = keyOf(room.roomId, rootId);
  const full = { ...content, "m.relates_to": { rel_type: type, event_id: rootId } };
  const txn = client.makeTxnId();
  pending.set(key, { ...pending.get(key), ...soon });
  bump(room.roomId);
  try {
    const { event_id } = await client.sendEvent(room.roomId, null, type as never, full as never, txn);
    const events = entry(key).events;
    if (!events.some((e) => e.getId() === event_id)) {
      const ev = new MatrixEvent({ type, event_id, room_id: room.roomId, sender: client.getSafeUserId(), origin_server_ts: Date.now(), content: full });
      own.add(ev);
      events.push(ev);
    }
  } catch (e) {
    // It mustn't go out later by itself, after someone has decided otherwise.
    const stuck = room.getEventForTxnId(txn);
    if (stuck?.status === EventStatus.NOT_SENT) client.cancelPendingEvent(stuck);
    throw e;
  } finally {
    const left = { ...pending.get(key) };
    for (const k of Object.keys(soon) as (keyof ThreadMarks)[]) if (left[k] === soon[k]) delete left[k];
    if (Object.keys(left).length) pending.set(key, left);
    else pending.delete(key);
    bump(room.roomId);
  }
}
export function renameThread(room: Room, root: MatrixEvent, to: string): Promise<void> {
  const name = [...to.trim()].slice(0, LONGEST_NAME).join("");
  return change(room, root, NAME_TYPES[0]!, { name }, { name });
}
export const setThreadDone = (room: Room, root: MatrixEvent, done: boolean): Promise<void> =>
  change(room, root, DONE_TYPES[0]!, { done }, { done: done ? { by: room.myUserId, ts: Date.now() } : null });

/* ---------- keeping up ---------- */

/** Servers can't see that an encrypted event is only a name, and would announce it as a new message. */
async function keepQuiet(client: MatrixClient): Promise<void> {
  const rules = (client.pushRules ?? (await client.getPushRules())).global.override ?? [];
  for (const type of MARK_TYPES) {
    if (rules.some((r) => r.conditions?.some((c) => (c as { value?: unknown }).value === type))) continue;
    await client.addPushRule("global", PushRuleKind.Override, `app.kite.quiet.${type}`, {
      conditions: [{ kind: "event_property_is", key: "content.m\\.relates_to.rel_type", value: type } as never],
      actions: [],
    });
  }
}

export function watchThreadMarks(client: MatrixClient): () => void {
  restore(client);
  pending.clear();
  failedAt.clear();
  for (const room of client.getRooms()) for (const ev of room.getLiveTimeline().getEvents()) if (markType(ev)) arrived(client, ev);
  const onEvent = (ev: MatrixEvent) => {
    if (markType(ev)) return arrived(client, ev);
    if (ev.getType() !== EventType.RoomRedaction) return;
    const gone = ev.getAssociatedId();
    for (const [key, k] of known) {
      if (!key.startsWith(`${ev.getRoomId()}|`) || !k.events.some((e) => e.getId() === gone)) continue;
      k.events = k.events.filter((e) => e.getId() !== gone);
      k.asked = false; // The one before it counts again, and it may not be here.
      bump(ev.getRoomId());
    }
  };
  // A gap in the sync: something may have been missed.
  const onReset = (room: Room | undefined, set: EventTimelineSet) => {
    if (!room || set !== room.getUnfilteredTimelineSet()) return;
    for (const [key, k] of known) if (key.startsWith(`${room.roomId}|`)) k.asked = false;
  };
  client.on(ClientEvent.Event, onEvent);
  client.on(RoomEvent.TimelineReset, onReset);
  void keepQuiet(client).catch((e) => console.warn("Could not silence thread names", e));
  return () => {
    client.off(ClientEvent.Event, onEvent);
    client.off(RoomEvent.TimelineReset, onReset);
  };
}
