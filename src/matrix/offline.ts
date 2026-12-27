/**
 * Older messages without a network. The SDK keeps about the last 50 events of each chat. This keeps what was loaded beyond that,
 * as the server sent it, so encrypted messages stay encrypted. It's only read when the server can't be reached.
 */
import { Direction, EventType, HTTPError, RoomEvent, type IRoomEvent, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { roomStore } from "./roomStore";

/** An unbroken stretch of a chat up to its newest message, oldest first. */
export interface Stretch {
  events: IRoomEvent[];
  /** Where the server goes on with what's older. Null at the very beginning, undefined if that isn't known. */
  token?: string | null;
}
type Page = Awaited<ReturnType<MatrixClient["createMessagesRequest"]>>;
/** For each chat. */
const KEPT = 300;
/** What the busiest chats have at least. */
const AT_LEAST = 120;
const SAVE_MS = 10_000;
/** Instead of a place from the server: the message that comes after what's wanted. */
const PLACE = "kite:";

const store = roomStore<Stretch>("kite-history");
/** Accounts that have left this device. Nothing may be written for them any more. */
const left = new Set<string>();
export async function forgetHistory(userId: string): Promise<void> {
  left.add(userId);
  await store.forget(userId);
}
const put = async (userId: string, roomId: string, s: Stretch) => void (left.has(userId) || (await store.put(userId, roomId, s)));

/* ---------- the rules ---------- */

/** Adds what's known now to what was kept. If they don't touch, something is missing in between, and only the new part counts. */
export function joined(old: Stretch | undefined, now: Stretch, kept = KEPT): Stretch {
  const first = now.events[0]?.event_id;
  if (!first) return old ?? now;
  const at = old?.events.findIndex((e) => e.event_id === first) ?? -1;
  const older = at > 0 ? old!.events.slice(0, at) : [];
  // Deleted since. The kept copy still has the text, and must not.
  const deleted = new Set(now.events.filter((e) => e.type === EventType.RoomRedaction).flatMap((e) => [e.redacts, (e.content as { redacts?: string }).redacts]));
  const events = [...older.filter((e) => !deleted.has(e.event_id)), ...now.events];
  if (events.length > kept) return { events: events.slice(-kept) };
  return { events, token: older.length || (at === 0 && now.token === undefined) ? old!.token : now.token };
}
/** Up to `limit` events before this one, newest first as the server gives them. Null if there are none. */
export function before(s: Stretch | undefined, id: string, limit: number, notBefore = 0): IRoomEvent[] | null {
  const at = s?.events.findIndex((e) => e.event_id === id) ?? -1;
  const found = at > 0 ? s!.events.slice(Math.max(0, at - limit), at).filter((e) => e.origin_server_ts >= notBefore) : [];
  return found.length ? found.reverse() : null;
}

/* ---------- keeping ---------- */

const raw = (ev: MatrixEvent) => ev.event as IRoomEvent;
const settled = (ev: MatrixEvent) => !ev.status && !!ev.getId()?.startsWith("$");
/** Where messages delete themselves, they do so here as well. */
function oldestAllowed(room: Room): number {
  const life = (room.currentState.getStateEvents("m.room.retention", "")?.getContent() as { max_lifetime?: unknown } | undefined)?.max_lifetime;
  return typeof life === "number" && life > 0 ? Date.now() - life : 0;
}
function current(room: Room): Stretch {
  let tl = room.getLiveTimeline();
  let events = tl.getEvents().filter(settled);
  for (let older = tl.getNeighbouringTimeline(Direction.Backward); older && events.length < KEPT; older = tl.getNeighbouringTimeline(Direction.Backward)) {
    tl = older;
    events = [...tl.getEvents().filter(settled), ...events];
  }
  const from = events[0]?.getTs();
  if (from === undefined) return { events: [] };
  // Replies in threads aren't part of the chat's own list, but the server sends them among the others.
  const ids = new Set(events.map((e) => e.getId()));
  const replies = room.getThreads().flatMap((t) => t.liveTimeline.getEvents()).filter((e) => settled(e) && !ids.has(e.getId()) && e.getTs() > from);
  const all = [...events];
  for (const r of replies.sort((a, b) => a.getTs() - b.getTs())) all.splice(Math.max(1, all.findLastIndex((e) => e.getTs() <= r.getTs()) + 1), 0, r);
  const token = tl.getPaginationToken(Direction.Backward);
  return { events: all.map(raw), token: token?.startsWith(PLACE) ? undefined : token };
}

/* ---------- reading ---------- */

const unreachable = (e: unknown) => !(e instanceof HTTPError && (e.httpStatus ?? 500) < 500);

/** Makes the SDK's way to older messages work without the server, for everything that uses it. */
export function keepHistory(client: MatrixClient): () => void {
  const me = client.getSafeUserId();
  left.delete(me);
  const ask = client.createMessagesRequest.bind(client);
  const anchorOf = (roomId: string, token: string | null): string | undefined => {
    if (token?.startsWith(PLACE)) return token.slice(PLACE.length);
    const timelines = client.getRoom(roomId)?.getUnfilteredTimelineSet().getTimelines() ?? [];
    return timelines.find((t) => t.getPaginationToken(Direction.Backward) === token)?.getEvents().find(settled)?.getId();
  };
  client.createMessagesRequest = async (roomId, from, limit = 30, dir, filter) => {
    if (dir !== Direction.Backward) return ask(roomId, from, limit, dir, filter);
    const fromServer = async () => {
      if (!from?.startsWith(PLACE)) return ask(roomId, from, limit, dir, filter);
      const path = `/rooms/${encodeURIComponent(roomId)}/context/${encodeURIComponent(from.slice(PLACE.length))}`;
      const { start } = await client.http.authedRequest<{ start: string }>("GET" as never, path, { limit: "0" });
      return ask(roomId, start, limit, dir, filter);
    };
    const kept = async (): Promise<Page | null> => {
      const anchor = !filter && anchorOf(roomId, from);
      const room = client.getRoom(roomId);
      if (!anchor || !room) return null;
      await saveNow(room);
      const chunk = before(await store.get(me, roomId), anchor, limit, oldestAllowed(room));
      return chunk && { chunk, start: from ?? "", end: PLACE + chunk.at(-1)!.event_id } as Page;
    };
    // Waiting for a connection that is known to be gone would take a minute.
    if (client.getSyncState() === "ERROR" || client.getSyncState() === "RECONNECTING") {
      const here = await kept().catch(() => null);
      if (here) return here;
    }
    try {
      return await fromServer();
    } catch (e) {
      const here = unreachable(e) ? await kept().catch(() => null) : null;
      if (here) return here;
      throw e;
    }
  };

  const changed = new Set<Room>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: Promise<unknown> = Promise.resolve();
  const saveNow = (room: Room) => (last = last.catch(() => undefined).then(async () => {
    if (!changed.delete(room)) return;
    const limit = oldestAllowed(room);
    const s = joined(await store.get(me, room.roomId), current(room));
    if (s.events.length) await put(me, room.roomId, { ...s, events: s.events.filter((e) => e.origin_server_ts >= limit) });
  }));
  const save = () => {
    clearTimeout(timer);
    timer = undefined;
    for (const room of [...changed]) void saveNow(room).catch((e) => console.warn("Could not keep older messages", e));
  };
  const touch = (room?: Room) => {
    if (!room) return;
    changed.add(room);
    timer ??= setTimeout(save, SAVE_MS);
  };
  const onTimeline = (_: MatrixEvent, room?: Room) => touch(room);
  const onRedaction = (_: MatrixEvent, room: Room) => touch(room);
  const onGone = (room: Room, membership: string) => void (membership !== "join" && store.forget(me, room.roomId).catch(() => undefined));
  const onHide = () => document.visibilityState === "hidden" && save();
  client.on(RoomEvent.Timeline, onTimeline);
  client.on(RoomEvent.Redaction, onRedaction);
  client.on(RoomEvent.MyMembership, onGone);
  document.addEventListener("visibilitychange", onHide);
  topUps.set(client, async (room) => {
    touch(room);
    await saveNow(room);
    const s = await store.get(me, room.roomId);
    if (!s?.token || s.events.length >= AT_LEAST) return;
    const res = await ask(room.roomId, s.token, 100, Direction.Backward);
    const known = new Set(s.events.map((e) => e.event_id));
    const older = res.chunk.filter((e) => !known.has(e.event_id)).reverse() as IRoomEvent[];
    // Something may have been saved in the meantime.
    last = last.catch(() => undefined).then(async () => {
      const now = await store.get(me, room.roomId);
      if (now?.events[0]?.event_id !== s.events[0]?.event_id) return;
      await put(me, room.roomId, { events: [...older, ...now!.events], token: res.end && res.end !== s.token ? res.end : null });
    });
    await last;
  });
  return () => {
    clearTimeout(timer);
    client.off(RoomEvent.Timeline, onTimeline);
    client.off(RoomEvent.Redaction, onRedaction);
    client.off(RoomEvent.MyMembership, onGone);
    document.removeEventListener("visibilitychange", onHide);
  };
}
const topUps = new WeakMap<MatrixClient, (room: Room) => Promise<void>>();
/** Fetches a bit more for a chat people are likely to open, without showing or decrypting it. */
export const keepMore = async (client: MatrixClient, room: Room): Promise<void> => topUps.get(client)?.(room);
