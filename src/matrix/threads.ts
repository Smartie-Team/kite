/**
 * The threads of all chats in one list. What syncs in live comes from the SDK. Older ones come from the server's own list,
 * asked for once per chat, so opening the list doesn't load every thread's messages. The answer is kept on the device.
 */
import { Direction, ReceiptType, RoomEvent, THREAD_RELATION_TYPE, MatrixEvent, type EventTimelineSet, type IEvent, type MatrixClient, type Room } from "matrix-js-sdk";
import { Thread, ThreadFilterType } from "matrix-js-sdk/lib/models/thread";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { release } from "./held";
import { sendReceipt } from "./receipts";
import { getSettings } from "@/settings";
import { getClient, useClient } from "./client";
import { useGlobalTick } from "./hub";
import { isMentioned, localUnread, threadUnread, useChats } from "./rooms";
import { lastReply, lastThreaded, sawStrays, settleStrays } from "./strays";
import { loadMarks, marksOf } from "./threadMarks";
import { threadLevel, type ThreadLevel } from "./threadNotify";
import type { ThreadMarks } from "./threadRules";
import { dropFromThreads, getThreads, putThreads, type StoredThread } from "./threadStore";

export interface ThreadItem extends ThreadMarks {
  roomId: string;
  id: string;
  root: MatrixEvent;
  last: MatrixEvent | null;
  count: number;
  unread: number;
  /** One of the unread replies mentions the person, or answers them. */
  mentioned: boolean;
  level: ThreadLevel;
  ts: number;
}
interface Listed { root: MatrixEvent; last: MatrixEvent | null; count: number }
interface RoomThreads { listed: Map<string, Listed>; next: string | null; at: number }

const useListed = create<{ client: unknown; rooms: Map<string, RoomThreads>; busy: number; failed: boolean }>(() => ({ client: null, rooms: new Map(), busy: 0, failed: false }));
const FRESH_MS = 5 * 60_000;
const PER_CHAT = 30;

async function fetchPage(roomId: string, from: string | null): Promise<void> {
  const client = getClient();
  const res = await client.createThreadListMessagesRequest(roomId, from, PER_CHAT, Direction.Backward, ThreadFilterType.All);
  const page = await Promise.all(res.chunk.map((raw) => {
    const about = raw.unsigned?.["m.relations"]?.["m.thread"] as { latest_event?: object; count?: number } | undefined;
    return revive(client, roomId, { root: raw, last: about?.latest_event ?? null, count: about?.count ?? 0 });
  }));
  if (useListed.getState().client !== client) return;
  const old = useListed.getState().rooms.get(roomId)?.listed;
  const listed = new Map([...(from && old ? old : []), ...page]);
  const next = res.chunk.length ? (res.end ?? null) : null;
  useListed.setState((s) => ({ rooms: new Map(s.rooms).set(roomId, { listed, next, at: Date.now() }) }));
  // Only the first page: the newest are what the list opens with.
  if (!from) void putThreads(client.getSafeUserId(), roomId, { next, threads: [...listed.values()].map((t) => ({ root: t.root.event, last: t.last?.event ?? null, count: t.count })) }).catch((e) => console.warn("Could not keep the threads", e));
}
/**
 * Readable before anyone sees it, so rows don't change their text a moment later. What was kept must not go through the SDK's
 * mapper: that adds it to the message that's here, and old news about a thread replaced newer ones.
 */
async function revive(client: MatrixClient, roomId: string, t: StoredThread, kept = false): Promise<[string, Listed]> {
  const mapper = client.getEventMapper({ decrypt: false });
  const here = (id: string) => client.getRoom(roomId)?.findEventById(id);
  const toEvent = (e: object) => {
    const raw = { ...e, room_id: roomId } as Partial<IEvent>;
    return kept ? (here(raw.event_id!) ?? new MatrixEvent(raw)) : mapper(raw);
  };
  const [root, last] = [t.root, t.last].map((e) => (e ? toEvent(e) : null));
  await Promise.all([root, last].map((e) => e && client.decryptEventIfNeeded(e).catch(() => undefined)));
  return [root!.getId()!, { root: root!, last: last?.isRedacted() ? null : last!, count: t.count }];
}

/** Has the list ready before anyone looks: first from the device, then from the server for chats it was never asked about. */
export function watchThreads(client: MatrixClient): () => void {
  let stopped = false;
  useListed.setState({ client, rooms: new Map(), failed: false });
  const onTimeline = (ev: MatrixEvent, room?: Room) => {
    if (room && ev.isRedaction()) forgetDeleted(client, room.roomId, ev.getAssociatedId() ?? (ev.getContent().redacts as string | undefined));
  };
  client.on(RoomEvent.Timeline, onTimeline);
  // What was deleted during a gap doesn't show in the news. So lists of chats that had one are asked for again, one by one.
  const outdated = new Set<string>();
  let asking = false;
  const onReset = (room: Room | undefined, set: EventTimelineSet) => {
    if (!room || set !== room.getUnfilteredTimelineSet()) return;
    outdated.add(room.roomId);
    if (asking) return;
    asking = true;
    void (async () => {
      await new Promise((r) => setTimeout(r, 2500)); // The chat list and the open chat come first.
      const kept = new Map(await getThreads(client.getSafeUserId()).catch(() => []));
      for (const id of outdated) {
        if (stopped) return;
        outdated.delete(id);
        if (kept.get(id)?.threads.length || useListed.getState().rooms.get(id)?.listed.size) await fetchPage(id, null).catch(() => undefined);
      }
    })().finally(() => (asking = false));
  };
  client.on(RoomEvent.TimelineReset, onReset);
  void (async () => {
    const stored = await getThreads(client.getSafeUserId()).catch(() => []);
    const rooms = new Map<string, RoomThreads>();
    await Promise.all(stored.map(async ([roomId, r]) => {
      if (client.getRoom(roomId)) rooms.set(roomId, { listed: new Map(await Promise.all(r.threads.map((t) => revive(client, roomId, t, true)))), next: r.next, at: 0 });
    }));
    if (stopped) return;
    // What the server has said meanwhile is newer.
    useListed.setState((s) => ({ rooms: new Map([...rooms, ...s.rooms]) }));
    await new Promise((r) => setTimeout(r, 2500)); // The chat list and the open chat come first.
    if (stopped || !Thread.hasServerSideListSupport) return;
    const missing = useChats.getState().order.filter((id) => useChats.getState().chats.get(id)?.membership === "join" && !useListed.getState().rooms.has(id));
    const work = async () => {
      for (let id = missing.shift(); id && !stopped; id = missing.shift()) await fetchPage(id, null).catch(() => undefined);
    };
    await Promise.all([work(), work()]);
  })();
  return () => {
    stopped = true;
    client.off(RoomEvent.Timeline, onTimeline);
    client.off(RoomEvent.TimelineReset, onReset);
  };
}

const deletions = new Map<string, { ids: Set<string>; timer: ReturnType<typeof setTimeout> }>();
/** The list still had the text of deleted messages, on the device as well. Asks for the chat's list again if one was in it. */
function forgetDeleted(client: MatrixClient, roomId: string, id: string | undefined): void {
  if (!id) return;
  const waiting = deletions.get(roomId);
  if (waiting) return void waiting.ids.add(id);
  const ids = new Set([id]);
  // Several often go at once.
  const timer = setTimeout(() => {
    deletions.delete(roomId);
    const listed = useListed.getState().rooms.get(roomId)?.listed;
    const shown = !!listed && [...listed.values()].some((t) => ids.has(t.root.getId()!) || (t.last && ids.has(t.last.getId()!)));
    void dropFromThreads(client.getSafeUserId(), roomId, ids).catch(() => false).then((kept) => {
      if ((kept || shown) && useListed.getState().client === client) return fetchPage(roomId, null);
    }).catch(() => undefined);
  }, 500);
  deletions.set(roomId, { ids, timer });
}

/** Asks the server for the threads of one chat, or of all of them, a few chats at a time. */
export async function loadThreads(only?: string): Promise<void> {
  const client = getClient();
  if (useListed.getState().client !== client) useListed.setState({ client, rooms: new Map(), failed: false });
  if (!Thread.hasServerSideListSupport) return;
  const { chats, order } = useChats.getState();
  const { rooms } = useListed.getState();
  const wanted = (only ? [only] : order.filter((id) => chats.get(id)?.membership === "join")).filter((id) => Date.now() - (rooms.get(id)?.at ?? 0) > FRESH_MS);
  if (!wanted.length) return;
  useListed.setState((s) => ({ busy: s.busy + 1, failed: false }));
  let failures = 0;
  const work = async () => {
    for (let id = wanted.shift(); id; id = wanted.shift()) await fetchPage(id, null).catch(() => failures++);
  };
  const asked = wanted.length;
  await Promise.all([work(), work(), work(), work()]);
  useListed.setState((s) => ({ busy: s.busy - 1, failed: failures === asked }));
}
export const loadMoreThreads = (roomId: string) => fetchPage(roomId, useListed.getState().rooms.get(roomId)?.next ?? null);

/**
 * How many replies a thread has. The SDK adds each new reply to the server's number, also when that number already has it.
 * So once all of a thread is here, the replies themselves are counted.
 */
export function replyCount(thread: Thread): number {
  const events = thread.liveTimeline.getEvents();
  const all = thread.initialEventsFetched && !thread.liveTimeline.getPaginationToken(Direction.Backward) && !thread.liveTimeline.getNeighbouringTimeline(Direction.Backward);
  if (!all) return thread.length;
  const isReply = (e: MatrixEvent) => e.isRelation(THREAD_RELATION_TYPE.name) && !e.isRedacted();
  const sending = thread.room.getPendingEvents().filter((e) => e.threadRootId === thread.id && isReply(e) && !events.includes(e));
  return events.filter(isReply).length + sending.length;
}

function threadsOf(room: Room, listed: Map<string, Listed> | undefined): ThreadItem[] {
  const items = new Map<string, ThreadItem>();
  const add = (id: string, root: MatrixEvent | undefined, last: MatrixEvent | null, count: number) => {
    if (!root || count < 1) return;
    const unread = threadUnread(room, id);
    items.set(id, { roomId: room.roomId, id, root, last, count, unread, mentioned: isMentioned(room, unread, id, last), level: threadLevel(room.client, id), ts: (last ?? root).getTs(), ...marksOf(room, root) });
  };
  listed?.forEach((t, id) => add(id, t.root, t.last, t.count));
  for (const t of room.getThreads()) {
    const old = listed?.get(t.id);
    const reply = lastReply(t);
    const last = reply && reply.getId() !== t.id && reply.getTs() >= (old?.last?.getTs() ?? 0) ? reply : (old?.last ?? null);
    add(t.id, t.rootEvent ?? room.findEventById(t.id) ?? old?.root, last, replyCount(t) || (old?.count ?? 0));
  }
  return [...items.values()];
}

/** Threads of one chat, or of all chats, with the latest reply first. */
/** What `useThreads` lists, for once. */
export function threadsNow(): ThreadItem[] {
  const client = getClient();
  const { rooms, client: owner } = useListed.getState();
  return [...useChats.getState().chats.values()].filter((c) => c.membership === "join" && c.kind !== "space").flatMap(({ roomId }) => {
    const room = client.getRoom(roomId);
    return room ? threadsOf(room, owner === client ? rooms.get(roomId)?.listed : undefined) : [];
  }).sort((a, b) => b.ts - a.ts);
}
export function useThreads(only?: string) {
  const client = useClient();
  const tick = useGlobalTick();
  const chats = useChats((s) => s.chats);
  const { rooms, busy, failed, client: owner } = useListed();
  const items = useMemo(() => {
    const ids = only ? [only] : [...chats.values()].filter((c) => c.membership === "join" && c.kind !== "space").map((c) => c.roomId);
    return ids.flatMap((id) => {
      const room = client.getRoom(id);
      return room ? threadsOf(room, owner === client ? rooms.get(id)?.listed : undefined) : [];
    }).sort((a, b) => b.ts - a.ts);
  }, [tick, chats, rooms, only]);
  useEffect(() => items.forEach((t) => void loadMarks(t.roomId, t.id)), [items]);
  /** Chats whose oldest threads the server hasn't sent yet. */
  const older = useMemo(() => new Set([...rooms].filter(([, r]) => r.next).map(([id]) => id)), [rooms]);
  return { items, loading: busy > 0, failed, older, more: only ? !!rooms.get(only)?.next : false };
}

export async function markThreadRead(t: ThreadItem): Promise<void> {
  const last = t.last;
  if (!last) return;
  const type = getSettings().sendReadReceipts ? ReceiptType.Read : ReceiptType.ReadPrivate;
  const client = getClient();
  const room = client.getRoom(t.roomId);
  const thread = room?.getThread(t.id);
  if (!room || !thread) {
    await client.sendReadReceipt(last, type);
    return void (room && release(room, [t.id]));
  }
  sawStrays(room, thread, last);
  const threaded = lastThreaded(thread, last);
  if (threaded) await sendReceipt(client, room, threaded, type);
  await settleStrays(client, room, localUnread(room, client.getSafeUserId()));
}
