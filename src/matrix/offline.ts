/**
 * Older messages from this device. The SDK keeps about the last 50 events of each chat. This keeps what was loaded beyond that,
 * as the server sent it, so encrypted messages stay encrypted. They come first, without asking the server, and without a network
 * they're all there is.
 */
import { Direction, EventType, HTTPError, RoomEvent, type IRoomEvent, type ISyncResponse, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { deletedIn, withoutDeleted } from "./deleted";
import { roomStore } from "./roomStore";

/** An unbroken stretch of a chat up to its newest message, oldest first. */
export interface Stretch {
  events: IRoomEvent[];
  /** Where the server goes on with what's older. Null at the very beginning, undefined if that isn't known. */
  token?: string | null;
}
type Page = Awaited<ReturnType<MatrixClient["createMessagesRequest"]>>;
/** For each chat. */
const KEPT = 600;
/** What the busiest chats have at least, and how many of those outside of threads. The server sends all replies in threads along. */
const AT_LEAST = 120;
const OWN = 24;
/** Whoever goes on beyond a page gets this many at once. One long answer is there much sooner than several short ones. */
const MORE = 100;
const SAVE_MS = 10_000;
/** Instead of a place from the server: the message that comes after what's wanted. */
export const PLACE = "kite:";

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
  const deleted = deletedIn(now.events);
  const events = [...older.filter((e) => !deleted.has(e.event_id)), ...now.events].map((e) => withoutDeleted(e, deleted));
  if (events.length > kept) return { events: events.slice(-kept) };
  return { events, token: older.length || (at === 0 && now.token === undefined) ? old!.token : now.token };
}
/** Up to `limit` events before this one, newest first as the server gives them. Null if there are none. */
export function before(s: Stretch | undefined, id: string, limit: number, notBefore = 0): IRoomEvent[] | null {
  const at = s?.events.findIndex((e) => e.event_id === id) ?? -1;
  const found = at > 0 ? s!.events.slice(Math.max(0, at - limit), at).filter((e) => e.origin_server_ts >= notBefore) : [];
  return found.length ? found.reverse() : null;
}

const without = (events: IRoomEvent[]): IRoomEvent[] => {
  const deleted = deletedIn(events);
  return events.map((e) => withoutDeleted(e, deleted));
};
/** What the server's news say about a chat: they follow what was there, unless it says that it left something out. */
export interface Tail extends Stretch { /** Where the server goes on before `first`, also once the oldest are cut off here. */ from?: string | null; first: string }
export function followed(old: Tail | undefined, now: { events?: IRoomEvent[]; limited?: boolean; prev_batch?: string | null }): Tail | undefined {
  const events = (now.events ?? []).filter((e) => e.event_id);
  if (!events.length) return old;
  if (old && !now.limited) {
    const known = new Set(old.events.map((e) => e.event_id));
    const all = without([...old.events, ...events.filter((e) => !known.has(e.event_id))]);
    return all.length > KEPT ? { ...old, token: undefined, events: all.slice(-KEPT) } : { ...old, events: all };
  }
  return { events: without(events), token: now.prev_batch, from: now.prev_batch, first: events[0]!.event_id };
}
const inThread = (e: IRoomEvent) => (e.content as { "m.relates_to"?: { rel_type?: string } })["m.relates_to"]?.rel_type === "m.thread";
const isMessage = (e: IRoomEvent) => (e.type === EventType.RoomMessage || e.type === EventType.RoomMessageEncrypted) && !inThread(e);

/* ---------- keeping ---------- */

const raw = (ev: MatrixEvent) => ev.event as IRoomEvent;
const settled = (ev: MatrixEvent) => !ev.status && !!ev.getId()?.startsWith("$");
/** Where messages delete themselves, they do so here as well. */
export function oldestAllowed(room: Room): number {
  const life = (room.currentState.getStateEvents("m.room.retention", "")?.getContent() as { max_lifetime?: unknown } | undefined)?.max_lifetime;
  return typeof life === "number" && life > 0 ? Date.now() - life : 0;
}
/** Says something about another message: that it's deleted, or what it says now. */
const isAbout = (e: IRoomEvent) => e.type === EventType.RoomRedaction || (e.content as { "m.relates_to"?: { rel_type?: string } })["m.relates_to"]?.rel_type === "m.replace";
/** `about`: what the server sent about messages that aren't here. The SDK drops those, and a deleted message stayed on the device. */
function current(room: Room, about: Iterable<IRoomEvent> = []): Stretch {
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
  const all = events.map(raw);
  const known = new Set([...ids, ...replies.map((r) => r.getId())]);
  const more = [...replies.map(raw), ...[...about].filter((e) => !known.has(e.event_id) && e.origin_server_ts > from)];
  for (const r of more.sort((a, b) => a.origin_server_ts - b.origin_server_ts)) all.splice(Math.max(1, all.findLastIndex((e) => e.origin_server_ts <= r.origin_server_ts) + 1), 0, r);
  const token = tl.getPaginationToken(Direction.Backward);
  return { events: all, token: token?.startsWith(PLACE) ? undefined : token };
}

/* ---------- reading ---------- */

interface News { tails: Map<string, Tail>; onChange?: (roomId: string) => void }
const heard = new WeakMap<MatrixClient, News>();
/**
 * Follows everything the server's news bring, chat by chat, from before the client starts. The SDK sorts replies into their threads,
 * and where a chat has been silent apart from those, its own list is empty and says nothing about what comes before.
 */
export function hearNews(client: MatrixClient): News {
  const news: News = { tails: new Map() };
  heard.set(client, news);
  const hear = (sync: Pick<ISyncResponse, "rooms">) => {
    for (const [roomId, room] of Object.entries(sync.rooms?.join ?? {})) {
      const tail = followed(news.tails.get(roomId), (room.timeline ?? {}) as Parameters<typeof followed>[1]);
      if (!tail || tail === news.tails.get(roomId)) continue;
      news.tails.set(roomId, tail);
      news.onChange?.(roomId);
    }
  };
  const { store: sdk } = client;
  const [saved, set] = [sdk.getSavedSync.bind(sdk), sdk.setSyncData.bind(sdk)];
  sdk.getSavedSync = async () => {
    const s = await saved();
    try {
      if (s) hear({ rooms: s.roomsData });
    } catch (e) {
      console.warn("Could not follow a chat", e);
    }
    return s;
  };
  sdk.setSyncData = (sync) => {
    // This only makes things faster. Whatever goes wrong here must never hold up the news themselves.
    try {
      hear(sync);
    } catch (e) {
      console.warn("Could not follow a chat", e);
    }
    return set(sync);
  };
  return news;
}

const unreachable = (e: unknown) => !(e instanceof HTTPError && (e.httpStatus ?? 500) < 500);

/** Makes the SDK's way to older messages work without the server, for everything that uses it. */
export function keepHistory(client: MatrixClient): () => void {
  const me = client.getSafeUserId();
  left.delete(me);
  const ask = client.createMessagesRequest.bind(client);
  const news = heard.get(client) ?? hearNews(client);
  const { tails } = news;
  /** Where each chat's last page ended. */
  const ends = new Map<string, string>();
  const about = new Map<string, Map<string, IRoomEvent>>();
  const anchorOf = (roomId: string, token: string | null): string | undefined => {
    if (token?.startsWith(PLACE)) return token.slice(PLACE.length);
    const tail = tails.get(roomId);
    if (token && tail?.from === token) return tail.first;
    const timelines = client.getRoom(roomId)?.getUnfilteredTimelineSet().getTimelines() ?? [];
    return timelines.find((t) => t.getPaginationToken(Direction.Backward) === token)?.getEvents().find(settled)?.getId();
  };
  client.createMessagesRequest = async (roomId, from, limit = 30, dir, filter) => {
    if (dir !== Direction.Backward) return ask(roomId, from, limit, dir, filter);
    const fromServer = async () => {
      const size = !filter && from && ends.get(roomId) === from ? Math.max(limit, MORE) : limit;
      if (!from?.startsWith(PLACE)) return ask(roomId, from, size, dir, filter);
      const s = await store.get(me, roomId).catch(() => undefined);
      if (s?.token && s.events[0]?.event_id === from.slice(PLACE.length)) return ask(roomId, s.token, size, dir, filter);
      const path = `/rooms/${encodeURIComponent(roomId)}/context/${encodeURIComponent(from.slice(PLACE.length))}`;
      const { start } = await client.http.authedRequest<{ start: string }>("GET" as never, path, { limit: "0" });
      return ask(roomId, start, size, dir, filter);
    };
    const kept = async (): Promise<Page | null> => {
      const anchor = !filter && anchorOf(roomId, from);
      const room = client.getRoom(roomId);
      if (!anchor || !room) return null;
      const chunk = before(await keeps.get(client)!(roomId), anchor, limit, oldestAllowed(room));
      return chunk && { chunk, start: from ?? "", end: PLACE + chunk.at(-1)!.event_id } as Page;
    };
    const page = await kept().catch(() => null) ?? await fromServer().catch(async (e: unknown) => {
      const here = unreachable(e) ? await kept().catch(() => null) : null;
      if (here) return here;
      throw e;
    });
    if (page.end) ends.set(roomId, page.end);
    for (const e of (page.chunk as IRoomEvent[]).filter(isAbout)) {
      if (!about.has(roomId)) about.set(roomId, new Map());
      about.get(roomId)!.set(e.event_id, e);
      touch(roomId);
    }
    return page;
  };

  const changed = new Set<string>();
  const together = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: Promise<unknown> = Promise.resolve();
  const saveNow = (roomId: string) => (last = last.catch(() => undefined).then(async () => {
    const room = client.getRoom(roomId);
    if (!room || !changed.delete(roomId)) return;
    const limit = oldestAllowed(room);
    const tail = tails.get(roomId);
    const old = await store.get(me, roomId);
    const heard = tail ? joined(old, tail) : old;
    const here = current(room, about.get(roomId)?.values());
    // What the server sent is complete. What the SDK has on hand lacks the replies in threads it hasn't loaded.
    const ids = new Set(heard?.events.map((e) => e.event_id));
    const s = tail && heard && here.events.every((e) => ids.has(e.event_id)) ? heard : joined(heard, here);
    if (s.events.length) await put(me, room.roomId, { ...s, events: s.events.filter((e) => e.origin_server_ts >= limit) });
  }));
  const save = () => {
    clearTimeout(timer);
    timer = undefined;
    for (const id of [...changed]) void saveNow(id).catch((e) => console.warn("Could not keep older messages", e));
  };
  const touch = (roomId?: string) => {
    if (!roomId) return;
    changed.add(roomId);
    timer ??= setTimeout(save, SAVE_MS);
  };
  news.onChange = touch;
  const onTimeline = (_: MatrixEvent, room?: Room) => touch(room?.roomId);
  const onRedaction = (_: MatrixEvent, room: Room) => touch(room.roomId);
  const onGone = (room: Room, membership: string) => {
    if (membership === "join") return;
    tails.delete(room.roomId);
    about.delete(room.roomId);
    void store.forget(me, room.roomId).catch(() => undefined);
  };
  const onHide = () => document.visibilityState === "hidden" && save();
  client.on(RoomEvent.Timeline, onTimeline);
  client.on(RoomEvent.Redaction, onRedaction);
  client.on(RoomEvent.MyMembership, onGone);
  document.addEventListener("visibilitychange", onHide);
  keeps.set(client, async (roomId) => {
    // What was there from the start hasn't been put together with what's kept.
    if (tails.has(roomId) && !together.has(roomId)) (together.add(roomId), changed.add(roomId));
    await saveNow(roomId);
    return store.get(me, roomId);
  });
  topUps.set(client, async (room) => {
    touch(room.roomId);
    await saveNow(room.roomId);
    const s = await store.get(me, room.roomId);
    if (!s?.token || s.events.length >= KEPT - MORE || (s.events.length >= AT_LEAST && s.events.filter(isMessage).length >= OWN)) return;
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
    delete news.onChange;
  };
}
const keeps = new WeakMap<MatrixClient, (roomId: string) => Promise<Stretch | undefined>>();
/** What this device has of a chat, up to its newest message. */
export const kept = async (client: MatrixClient, roomId: string): Promise<Stretch | undefined> => keeps.get(client)?.(roomId);
const topUps = new WeakMap<MatrixClient, (room: Room) => Promise<void>>();
/** Fetches a bit more for a chat people are likely to open, without showing or decrypting it. */
export const keepMore = async (client: MatrixClient, room: Room): Promise<void> => topUps.get(client)?.(room);
