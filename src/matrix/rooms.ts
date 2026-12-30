import {
  ClientEvent,
  Direction,
  EventStatus,
  EventType,
  JoinRule,
  KnownMembership,
  NotificationCountType,
  RestrictedAllowType,
  THREAD_RELATION_TYPE,
  ThreadFilterType,
  type EventTimeline, type MatrixClient,
  type MatrixEvent,
  Room,
} from "matrix-js-sdk";
import { tr } from "@/i18n";
import { create } from "zustand";
import { KEYS } from "@/config";
import { chatLevel, chosenLevel, setChatLevel, type ChatLevel } from "./chatNotify";
import { isQuiet, threadLevel } from "./threadNotify";
import { getClient, pokeSync } from "./client";
import { caughtUp } from "./rounds";
import { askedNames, hasReadBy, isBlocked, isCallEvent, isMentionOf, isMessageLike, memberName, sendState, serviceText, setBlocked, summarize, type SendState } from "./events";
import { heldMentions, heldThreads, heldUnread, hold, release } from "./held";
import { atOnce, forgetHopes, withHopes } from "./hopes";
import { attachHub, bump, onRoomsChanged } from "./hub";
import type { Thread } from "matrix-js-sdk/lib/models/thread";
import { loadThread } from "./threadLoad";
import { isStray, lastRead, lastReply, ownReceipt, readIndex, straysAfterRead, unreadReplies, unseenStrays } from "./strays";

export type ChatKind = "dm" | "group" | "channel" | "saved" | "space";

export interface Chat {
  roomId: string;
  name: string;
  avatarMxc: string | null;
  kind: ChatKind;
  /** The other person, for one-to-one chats. */
  peerId: string | null;
  membership: "join" | "invite" | "knock";
  inviter: string | null;
  previewSender: string | null;
  preview: string;
  /** The preview is a reply in a thread. */
  previewInThread: boolean;
  ts: number;
  unread: number;
  /** Unread replies in threads. Not part of `unread`. */
  /** Without the threads that were told to be quiet. */
  threadUnread: number;
  /** Those of them in threads that notify although the chat may be muted. */
  loudThreads: number;
  /** Those of them that the server no longer counts, see held.ts. */
  heldThreads: number;
  highlight: number;
  /** Something unread mentions the person, or answers them: in the chat itself, or there or in one of its threads. */
  mentionedHere: boolean;
  mentioned: boolean;
  markedUnread: boolean;
  muted: boolean;
  /** What it notifies about. */
  level: ChatLevel;
  pinned: boolean;
  pinOrder: number;
  archived: boolean;
  encrypted: boolean;
  lastOwn: SendState | null;
  typing: string[];
  online: boolean;
  memberCount: number;
  isPublic: boolean;
}

interface ChatsState {
  chats: Map<string, Chat>;
  /** Chats sorted for display: pinned first, then newest. */
  order: string[];
}
export const useChats = create<ChatsState>(() => ({ chats: new Map(), order: [] }));

export const useChat = (roomId: string | null | undefined) => useChats((s) => (roomId ? s.chats.get(roomId) : undefined));

/* ---------- direct chats ---------- */

function directMap(client: MatrixClient): Map<string, string> {
  const map = new Map<string, string>();
  const content = client.getAccountData(EventType.Direct)?.getContent() ?? {};
  for (const [userId, ids] of Object.entries(content)) {
    if (Array.isArray(ids)) for (const id of ids) map.set(id as string, userId);
  }
  return map;
}
let directs = new Map<string, string>();

export async function markDirect(client: MatrixClient, roomId: string, userId: string | null): Promise<void> {
  const current = { ...(client.getAccountData(EventType.Direct)?.getContent() as Record<string, string[]> | undefined) };
  for (const key of Object.keys(current)) {
    current[key] = (current[key] ?? []).filter((id) => id !== roomId);
    if (!current[key]!.length) delete current[key];
  }
  if (userId) current[userId] = [roomId, ...(current[userId] ?? [])];
  await client.setAccountData(EventType.Direct, current);
}

export function savedMessagesRoomId(client: MatrixClient): string | null {
  const id = client.getAccountData(KEYS.savedMessages as never)?.getContent().room_id as string | undefined;
  return id && client.getRoom(id)?.getMyMembership() === KnownMembership.Join ? id : null;
}

/* ---------- summary of one room ---------- */

export function chatKind(room: Room): ChatKind {
  if (room.isSpaceRoom()) return "space";
  if (savedMessagesRoomId(room.client) === room.roomId) return "saved";
  if (peerIdOf(room)) return "dm";
  const pl = room.currentState.getStateEvents(EventType.RoomPowerLevels, "")?.getContent();
  if (pl && (pl.events?.[EventType.RoomMessage] ?? pl.events_default ?? 0) > (pl.users_default ?? 0)) return "channel";
  return "group";
}

export function peerIdOf(room: Room): string | null {
  // An invitation says itself that it's from one person to another. The account's own list knows only after joining.
  return directs.get(room.roomId) ?? (room.getMyMembership() === KnownMembership.Invite ? (room.getDMInviter() ?? null) : null);
}

/** A chat keeps the name of the person who left it. The SDK would call it an empty room. */
function nameOfGone(client: MatrixClient, room: Room, peerId: string): string | null {
  const last = room.getMember(peerId)?.events.member;
  const gone = last?.getContent().membership;
  if ((gone !== "leave" && gone !== "ban") || room.currentState.getStateEvents(EventType.RoomName, "")?.getContent().name) return null;
  return (last!.getContent().displayname as string) || (last!.getPrevContent().displayname as string) || client.getUser(peerId)?.displayName || memberName(room, peerId);
}

const shownBeforeGap = new WeakMap<Room, MatrixEvent>();
let PREVIEW_CACHE = new WeakMap<Room, { key: string; event: MatrixEvent | null }>();
function lastDisplayable(room: Room): MatrixEvent | null {
  const events = room.getLiveTimeline().getEvents();
  const pending = room.getPendingEvents();
  const sending = pending.findLast((e) => isMessageLike(e) && !e.threadRootId);
  // One that failed a while ago isn't the newest any more.
  if (sending && (sending.status !== EventStatus.NOT_SENT || sending.getTs() >= (events.at(-1)?.getTs() ?? 0))) return sending;
  const key = `${events.length}:${events.at(-1)?.getId()}:${events.at(-1)?.isRedacted()}`;
  const hit = PREVIEW_CACHE.get(room);
  if (hit?.key === key && hit.event && !hit.event.isRedacted() && !isBlocked(hit.event)) return hit.event;
  let found: MatrixEvent | undefined;
  // What came after a gap may be nothing but reactions. Once the gap is filled, what's before it is linked to that.
  for (let line: EventTimeline | null = room.getLiveTimeline(); line && !found; line = line.getNeighbouringTimeline(Direction.Backward)) {
    found = line.getEvents().findLast((ev) => !ev.isRedacted() && (!ev.threadRootId || ev.threadRootId === ev.getId()) && (isMessageLike(ev) || isCallEvent(ev) || serviceText(ev, room)));
  }
  // Until the gap is filled there may be nothing to show yet. What was there is better than an empty row.
  const old = shownBeforeGap.get(room);
  if (found) shownBeforeGap.delete(room);
  else if (old && !old.isRedacted() && !isBlocked(old)) return old;
  PREVIEW_CACHE.set(room, { key, event: found ?? null });
  return found ?? null;
}

/** The newest reply in any thread. A chat where people only write in threads is still an active one. */
function lastInThreads(room: Room): MatrixEvent | null {
  let found: MatrixEvent | null = null;
  for (const t of room.getThreads()) {
    const ev = lastReply(t);
    if (ev && ev.getId() !== t.id && !ev.isRedacted() && isMessageLike(ev) && ev.getTs() > (found?.getTs() ?? 0)) found = ev;
  }
  return found;
}

const cameIn = (e: MatrixEvent, me: string) => e.getType() === EventType.RoomMember && e.getStateKey() === me && e.getContent().membership === "join" && e.getPrevContent().membership !== "join";
/**
 * What someone hasn't read in the chat itself, going by receipts and own messages. The server counts other things: it goes on
 * counting what was deleted since, doesn't take an own message from another device as having read what's before it, and says
 * zero for muted chats. Undefined if reading stopped further up than what's on this device.
 */
export function unreadHere(room: Room, me: string): MatrixEvent[] | undefined {
  // Someone who has never read anything here begins with what came after they joined.
  const start = lastRead(room, me)
    ? () => Math.max(readIndex(room, me, events), events.findLastIndex((e) => hasReadBy(e, me)))
    : () => events.findLastIndex((e) => hasReadBy(e, me) || cameIn(e, me));
  let line = room.getLiveTimeline();
  let events = line.getEvents();
  let from = start();
  // Once a gap has been filled, what's before it is linked to the newest part.
  for (let older = line.getNeighbouringTimeline(Direction.Backward); from < 0 && older; older = line.getNeighbouringTimeline(Direction.Backward)) {
    line = older;
    events = [...line.getEvents(), ...events];
    from = start();
  }
  if (from < 0 && (line.getPaginationToken(Direction.Backward) || !lastRead(room, me))) return undefined;
  return events.slice(from + 1).filter((e) => (isMessageLike(e) || isCallEvent(e)) && !e.isRedacted());
}
/** What came after the last message someone has read, as far as it's on this device. */
function newOnDevice(room: Room, me: string): MatrixEvent[] {
  const here = unreadHere(room, me);
  const read = lastRead(room, me);
  if (here || !read) return here ?? [];
  const older = beforeGap.get(room);
  return [...(older?.read === read ? older.unread : []), ...room.getLiveTimeline().getEvents()].filter((e) => isMessageLike(e) && !e.isRedacted());
}
/** What was unread when a gap came. It still is, as long as the receipt hasn't moved, until the gap is filled. */
const beforeGap = new WeakMap<Room, { read: string | null; unread: MatrixEvent[] }>();
export const localUnread = (room: Room, me: string): number => newOnDevice(room, me).length;

/**
 * The threads each server says have something unread. In encrypted chats the SDK drops the server's count, misses the reply
 * that starts a thread, and takes every thread as read until the person has read one. This is the one place where it's
 * told which threads the server listed, also when it starts from what's stored.
 */
const unreadThreads = new WeakMap<Room, Set<string>>();
/** What was unread in each thread before the server's newest answer. See `held.ts`. */
const countsBefore = new WeakMap<Room, Map<string, number>>();
const reset = Room.prototype.resetThreadUnreadNotificationCountFromSync;
Room.prototype.resetThreadUnreadNotificationCountFromSync = function (ids: string[] = []) {
  release(this, heldThreads(this).filter((id) => this.getThread(id) && !heldUnread(this, id, 0)));
  const before = new Map([...new Set([...(unreadThreads.get(this) ?? []), ...this.getThreads().map((t) => t.id)])].map((id) => [id, countedIn(this, id)]));
  for (const [id, n] of before) {
    if (!n) before.delete(id);
    else if (!ids.includes(id)) keepUnread(this, id, n);
  }
  countsBefore.set(this, before);
  unreadThreads.set(this, new Set(ids));
  reset.call(this, ids);
};
const keepUnread = (room: Room, id: string, n: number) => {
  countsBefore.get(room)?.delete(id);
  hold(room, id, n + heldUnread(room, id, n), mentionsIn(room, id));
};
// Tuwunel also lists threads that have just been read, with a zero.
const setCount = Room.prototype.setThreadUnreadNotificationCount;
Room.prototype.setThreadUnreadNotificationCount = function (threadId, type, count) {
  if (type === NotificationCountType.Total) {
    const before = countsBefore.get(this)?.get(threadId) ?? 0;
    if (count < before) keepUnread(this, threadId, before);
    countsBefore.get(this)?.delete(threadId);
    if (count === 0) unreadThreads.get(this)?.delete(threadId);
  }
  setCount.call(this, threadId, type, count);
};
/**
 * Something this person wrote on another device may have set all threads to zero before new replies even got here. So those
 * are held as well, unless a receipt says that they've been read.
 */
const { addLiveEvents } = Room.prototype;
Room.prototype.addLiveEvents = async function (this: Room, ...args: Parameters<typeof addLiveEvents>) {
  // The first answer after signing in is history. What's unread there only the server knows.
  const news = !args[1].fromCache && !!this.client.getSyncState() && !isMuted(this.client, this.roomId);
  const held = new Map(heldThreads(this).map((id) => [id, heldUnread(this, id, 0)]));
  await addLiveEvents.apply(this, args);
  // A chat that has just been joined comes with its history as well.
  if (!news || (args[1].timelineWasEmpty && !gaps.has(this))) return void gaps.delete(this);
  const joined = args[0].findLastIndex((e) => cameIn(e, this.myUserId));
  if (joined >= 0) gaps.delete(this);
  const came = new Map<string, MatrixEvent[]>();
  for (const ev of args[0].slice(joined + 1)) {
    const id = ev.threadRootId;
    if (!id || id === ev.getId()) continue;
    // An own reply says that everything before it has been read.
    if (hasReadBy(ev, this.myUserId)) came.set(id, []), held.delete(id);
    else if (isMessageLike(ev) && !ev.isRedacted()) came.set(id, [...(came.get(id) ?? []), ev]);
  }
  for (const [id, replies] of came) holdNew(this, id, held.get(id) ?? 0, replies);
  void newInGap(this, args[0].some((e) => e.getSender() === this.myUserId)).catch(() => undefined);
};
function holdNew(room: Room, id: string, before: number, replies: MatrixEvent[]): void {
  const want = before + replies.length;
  if (isQuiet(threadLevel(room.client, id)) || threadUnread(room, id) >= want) return;
  hold(room, id, want - countedIn(room, id), heldMentions(room, id) + replies.filter((e) => isMentionOf(room.client, e)).length);
}
/** After a gap the news have only the last few messages. What else is new in a thread shows once it has loaded. */
function holdSince(room: Room, newest: number, thread: Thread, unread: number): void {
  void loadThread(thread).then(() => {
    const own = thread.timeline.findLastIndex((e) => e.getId() !== thread.id && hasReadBy(e, room.myUserId));
    const joined = room.getMember(room.myUserId)?.events.member;
    const since = joined && cameIn(joined, room.myUserId) ? Math.max(newest, joined.getTs()) : newest;
    const came = thread.timeline.slice(own + 1).filter((e) => e.getTs() > since && e.getId() !== thread.id && isMessageLike(e) && !e.isRedacted());
    if (!came.length) return;
    holdNew(room, thread.id, own >= 0 && thread.timeline[own]!.getTs() > newest ? 0 : unread, came);
    bump(room.roomId);
  }, () => undefined);
}
/** Until the news after a gap are in: when the newest message was that was here before, and which threads were. */
const gaps = new WeakMap<Room, { newest: number; threads: Set<string> }>();
const { resetLiveTimeline } = Room.prototype;
Room.prototype.resetLiveTimeline = function (this: Room, ...args: Parameters<typeof resetLiveTimeline>) {
  const threads = this.client.getSyncState() && !isMuted(this.client, this.roomId) ? this.getThreads() : [];
  const newest = Math.max(0, ...[...this.getLiveTimeline().getEvents(), ...threads.flatMap((t) => t.replyToEvent ?? [])].map((e) => e.getTs()));
  const before = threads.map((t) => [t, threadUnread(this, t.id)] as const);
  beforeGap.set(this, { read: lastRead(this, this.myUserId), unread: newOnDevice(this, this.myUserId) });
  const shown = lastDisplayable(this);
  if (shown && !shown.status) shownBeforeGap.set(this, shown);
  resetLiveTimeline.apply(this, args);
  if (!newest) return;
  gaps.set(this, { newest, threads: new Set(threads.map((t) => t.id)) });
  for (const [thread, unread] of before) holdSince(this, newest, thread, unread);
};
/** Threads that began in the gap. If this person wrote something meanwhile, the server may not say a word about them. */
async function newInGap(room: Room, silent: boolean): Promise<void> {
  const gap = gaps.get(room);
  gaps.delete(room);
  if (!gap) return;
  if (silent) {
    const { chunk } = await room.client.createThreadListMessagesRequest(room.roomId, null, 20, Direction.Backward, ThreadFilterType.All);
    const roots = chunk.map(room.client.getEventMapper()).filter((e) => !room.getThread(e.getId()!) && (e.getServerAggregatedRelation<{ latest_event?: { origin_server_ts?: number } }>(THREAD_RELATION_TYPE.name)?.latest_event?.origin_server_ts ?? 0) > gap.newest);
    room.processThreadRoots(roots, false);
  }
  for (const thread of room.getThreads()) if (!gap.threads.has(thread.id)) holdSince(room, gap.newest, thread, 0);
}
const mentionsIn = (room: Room, threadId: string): number => {
  const counted = Math.max(room.getThreadUnreadNotificationCount(threadId, NotificationCountType.Highlight), heldMentions(room, threadId));
  const here = counted ? stillThere(room, threadId) : undefined;
  return here && !here.some((e) => e.isBeingDecrypted()) ? Math.min(counted, here.filter((e) => isMentionOf(room.client, e)).length) : counted;
};
/** Unread replies in one thread. */
export function threadUnread(room: Room, threadId: string): number {
  const strays = unseenStrays(room, room.myUserId, threadId);
  const total = room.getThreadUnreadNotificationCount(threadId, NotificationCountType.Total);
  const encrypted = room.hasEncryptionStateEvent();
  const level = threadLevel(room.client, threadId);
  if (isQuiet(level)) return Math.max(total + heldUnread(room, threadId, total), unnoticed(room, threadId)) + (encrypted ? 0 : strays);
  // Muted chats have no number for their threads, as the server has none.
  if (level === "all" || !isMuted(room.client, room.roomId)) {
    const known = unreadReplies(room, threadId, room.getThread(threadId)?.liveTimeline.getEvents() ?? []);
    if (known) return known.length;
  }
  const counted = countedIn(room, threadId);
  const most = stillThere(room, threadId)?.length ?? Infinity;
  // In encrypted chats the SDK counts by itself, and already puts the strays in the thread.
  return Math.min(most, counted + heldUnread(room, threadId, counted)) + (encrypted && total ? 0 : strays);
}
/**
 * The reply after which the unread ones begin, or null if everything is read. Undefined if that's further up than `events` go.
 * Only a thread without any receipt is judged by how many replies the server counts. With `whole` there's nothing further up.
 */
export function threadPlace(room: Room, threadId: string, events: MatrixEvent[], whole = false): string | null | undefined {
  const me = room.myUserId;
  const before = (first?: MatrixEvent) => (first ? events[events.indexOf(first) - 1]?.getId() : null);
  const unread = unreadReplies(room, threadId, events);
  if (unread) return before(unread[0]);
  const thread = room.getThread(threadId);
  const count = threadUnread(room, threadId);
  const receipt = thread && ownReceipt(thread, me);
  if (!count && !receipt) return null;
  const others = events.filter((e) => e.getSender() !== me && e.getId() !== threadId && isMessageLike(e) && !e.isRedacted());
  // The message it's on may be gone.
  if (receipt) return whole ? before(others.find((e) => e.getTs() > receipt.data.ts)) : undefined;
  return others.length >= count ? before(others.at(-count)) : undefined;
}
/** What can be unread at most, if the whole thread is on this device. The server goes on counting replies that were deleted. */
function stillThere(room: Room, threadId: string): MatrixEvent[] | undefined {
  const thread = room.getThread(threadId);
  if (!thread) return emptied.get(room)?.has(threadId) ? [] : undefined;
  if (!thread.initialEventsFetched || thread.liveTimeline.getPaginationToken(Direction.Backward) || thread.liveTimeline.getNeighbouringTimeline(Direction.Backward)) return undefined;
  const events = thread.liveTimeline.getEvents();
  return events.slice(events.findLastIndex((e) => hasReadBy(e, room.myUserId) && e.getId() !== threadId) + 1)
    .filter((e) => e.getId() !== threadId && isMessageLike(e) && !e.isRedacted() && !isStray(e, thread));
}
/** Threads whose last reply was deleted. Neither the SDK nor the server lists them any more, but the server still counts them. */
const emptied = new WeakMap<Room, Set<string>>();
const askedFor = new WeakMap<Room, Set<string>>();
/**
 * The server only sends the names of people whose messages are in the news. After a gap the last message may be from someone
 * else, and all there was to show was a piece of their address.
 */
export function askName(room: Room, userId: string): void {
  if (room.getMember(userId)) return;
  const names = askedNames.get(room) ?? new Map<string, string>();
  if (names.has(userId)) return;
  askedNames.set(room, names.set(userId, ""));
  room.client.getStateEvent(room.roomId, EventType.RoomMember, userId).then((c) => {
    if (typeof c.displayname !== "string") return;
    names.set(userId, c.displayname);
    bump(room.roomId);
  }, () => void names.delete(userId));
}
/** An unread thread that isn't here may just not have come yet. So ask once. */
function askAbout(room: Room, threadId: string): void {
  const ids = askedFor.get(room) ?? new Set<string>();
  if (ids.has(threadId)) return;
  askedFor.set(room, ids.add(threadId));
  room.client.relations(room.roomId, threadId, THREAD_RELATION_TYPE.name, null, { limit: 1 }).then(({ events }) => {
    if (events.length) return;
    // Still being loaded. Asked again if it goes away after that.
    if (room.getThread(threadId)) return void ids.delete(threadId);
    emptied.set(room, (emptied.get(room) ?? new Set()).add(threadId));
    bump(room.roomId);
  }, () => void ids.delete(threadId));
}
/** What the server and the SDK count in a thread, without strays. */
function countedIn(room: Room, threadId: string): number {
  const total = room.getThreadUnreadNotificationCount(threadId, NotificationCountType.Total);
  if (total || !unreadThreads.get(room)?.has(threadId)) return total;
  const thread = room.getThread(threadId);
  if (!thread) return 1;
  const me = room.myUserId;
  const readUpTo = ownReceipt(thread, me)?.eventId;
  const events = thread.liveTimeline.getEvents();
  let n = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]!;
    if (ev.getId() === threadId || ev.getId() === readUpTo || hasReadBy(ev, me)) break;
    if (isMessageLike(ev) && !ev.isRedacted() && !isStray(ev, thread)) n++;
  }
  return n;
}
/** The server doesn't count what doesn't notify. This is how much came after the last reply someone has read, as far as it's known. */
function unnoticed(room: Room, threadId: string): number {
  const thread = room.getThread(threadId);
  const readUpTo = (thread && ownReceipt(thread, room.myUserId))?.eventId;
  if (!thread || !readUpTo) return 0;
  const events = thread.liveTimeline.getEvents();
  const from = events.findLastIndex((e) => e.getId() === readUpTo || hasReadBy(e, room.myUserId));
  return from < 0 ? 0 : events.slice(from + 1).filter((e) => isMessageLike(e) && !e.isRedacted() && !isStray(e, thread)).length;
}
/**
 * Whether one of the `unread` messages in a chat, or in one of its threads, is for this person. In encrypted chats the
 * server can't tell, and the SDK misses those that came while the app was closed or that start a thread. So look there too.
 * `last` is the newest reply of a thread that isn't loaded.
 */
export function isMentioned(room: Room, unread: number, threadId?: string, last?: MatrixEvent | null): boolean {
  // Between two people everything is meant for the other one.
  if (unread <= 0 || peerIdOf(room)) return false;
  // The "@" button in the thread leads to these, so this says the same.
  const known = threadId ? unreadReplies(room, threadId, room.getThread(threadId)?.liveTimeline.getEvents() ?? []) : unreadHere(room, room.myUserId);
  if (known && known.length && !known.some((e) => e.isBeingDecrypted())) return known.some((e) => isMentionOf(room.client, e));
  if (!threadId && newOnDevice(room, room.myUserId).some((e) => isMentionOf(room.client, e))) return true;
  const type = NotificationCountType.Highlight;
  if ((threadId ? mentionsIn(room, threadId) : room.getRoomUnreadNotificationCount(type)) > 0) return true;
  if (!room.hasEncryptionStateEvent()) return false;
  const events = threadId ? (room.getThread(threadId)?.liveTimeline.getEvents() ?? (last ? [last] : [])) : room.getLiveTimeline().getEvents();
  let left = unread;
  for (let i = events.length - 1; i >= 0 && left > 0; i--) {
    const ev = events[i]!;
    if (hasReadBy(ev, room.myUserId)) return false;
    if (!isMessageLike(ev) || ev.isRedacted() || (!threadId && ev.threadRootId && ev.threadRootId !== ev.getId())) continue;
    left--;
    if (!ev.isBeingDecrypted() && room.client.getPushActionsForEvent(ev)?.tweaks?.highlight) return true;
  }
  return false;
}
/** What's left after the receipt that has just been sent, in the chat itself or in one of its threads. */
export const unreadAfter = (room: Room, threadId?: string): number => (threadId ? unnoticed(room, threadId) : localUnread(room, room.myUserId));
function allThreadsUnread(room: Room): { all: number; loud: number; held: number; mentioned: boolean } {
  const sum = { all: 0, loud: 0, held: 0, mentioned: false };
  for (const id of new Set([...(unreadThreads.get(room) ?? []), ...heldThreads(room), ...room.getThreads().map((t) => t.id)])) {
    const level = threadLevel(room.client, id);
    // A mention in a quiet thread still counts.
    const n = isQuiet(level) ? mentionsIn(room, id) : threadUnread(room, id);
    if (n && !room.getThread(id)) askAbout(room, id);
    sum.mentioned ||= isMentioned(room, n, id);
    sum.all += n;
    if (level === "all") sum.loud += n;
    if (!isQuiet(level) && n) sum.held += Math.max(0, n - countedIn(room, id) - unseenStrays(room, room.myUserId, id));
  }
  return sum;
}

/** Not every message notifies, by this person's choice for the chat. */
export function isMuted(client: MatrixClient, roomId: string): boolean {
  const level = chosenLevel(client.pushRules, roomId);
  return level === "mentions" || level === "none";
}

export function lastReadByOthers(room: Room): MatrixEvent | null {
  const me = room.myUserId;
  const events = room.getLiveTimeline().getEvents();
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]!;
    if (ev.getSender() !== me && isMessageLike(ev)) return ev; // Replying implies having read.
    if (room.getReceiptsForEvent(ev).some((r) => r.userId !== me)) return ev;
  }
  return null;
}

function summarizeRoom(client: MatrixClient, room: Room): Chat | null {
  const membership = room.getMyMembership();
  if (membership !== KnownMembership.Join && membership !== KnownMembership.Invite && membership !== KnownMembership.Knock) return null;
  const me = client.getSafeUserId();
  const kind = chatKind(room);
  const peerId = kind === "dm" ? peerIdOf(room) : null;
  const inChat = membership === "join" ? lastDisplayable(room) : null;
  const reply = membership === "join" && kind !== "space" ? lastInThreads(room) : null;
  const previewInThread = !!reply && reply.getTs() > (inChat?.getTs() ?? 0);
  const last = previewInThread ? reply : inChat;
  const inviter = membership === "invite" ? (room.getMember(me)?.events.member?.getSender() ?? null) : null;

  let preview = "";
  let previewSender: string | null = null;
  let lastOwn: SendState | null = null;
  if (membership === "invite") preview = kind === "dm" || !inviter ? tr`Wants to chat with you` : tr`${memberName(room, inviter)} invited you`;
  else if (membership === "knock") preview = tr`Waiting for approval`;
  else if (last) {
    preview = summarize(last, room);
    const messageLike = isMessageLike(last);
    if (last.getSender() === me && messageLike) {
      const state = sendState(last, !previewInThread && kind !== "saved" && isReadByOthers(room, last));
      // Who has read a thread isn't known here, and one tick would say nobody has.
      lastOwn = previewInThread && state === "sent" ? null : state;
    }
    if (messageLike && kind === "group") {
      previewSender = last.getSender() === me ? tr`You` : memberName(room, last.getSender());
      if (last.getSender()) askName(room, last.getSender()!);
    }
  }

  // Also when others have written since, or it was in a thread: someone has to look after it.
  if (membership === "join" && room.getPendingEvents().some((e) => isMessageLike(e) && sendState(e, false) === "failed")) lastOwn = "failed";

  const own = room.getMember(me)?.events.member;
  const ts = last?.getTs() ?? own?.getTs() ?? 0;
  const muted = isMuted(client, room.roomId);
  // Threads have a list of their own, so their replies don't keep a chat unread after someone has read it.
  const counted = room.getRoomUnreadNotificationCount(NotificationCountType.Total);
  const total = counted && !room.hasEncryptionStateEvent() ? Math.max(0, counted - straysAfterRead(room, me).length) : counted;
  const here = membership === "join" ? unreadHere(room, me) : undefined;
  const mentions = here?.filter((e) => isMentionOf(client, e)).length;
  const highlight = room.getUnreadNotificationCount(NotificationCountType.Highlight) - (mentions === undefined ? 0 : room.getRoomUnreadNotificationCount(NotificationCountType.Highlight) - mentions);
  const threads = membership === "join" && kind !== "space" ? allThreadsUnread(room) : { all: 0, loud: 0, held: 0, mentioned: false };
  const unread = membership === "invite" ? 1 : kind === "saved" ? 0 : (here?.length ?? Math.max(total, localUnread(room, me)));
  const mentionedHere = membership === "join" && isMentioned(room, unread);
  const pin = room.tags["m.favourite"];
  const peer = peerId ? room.getMember(peerId) : null;
  return {
    roomId: room.roomId,
    name: kind === "saved" ? tr`Saved Messages` : ((peerId && nameOfGone(client, room, peerId)) ?? room.name),
    avatarMxc: room.getMxcAvatarUrl() ?? (peerId ? (peer?.getMxcAvatarUrl() ?? room.getAvatarFallbackMember()?.getMxcAvatarUrl() ?? null) : null),
    kind,
    peerId,
    membership,
    inviter,
    preview,
    previewSender,
    previewInThread,
    ts,
    unread,
    mentionedHere,
    mentioned: mentionedHere || threads.mentioned,
    threadUnread: threads.all,
    loudThreads: threads.loud,
    heldThreads: threads.held,
    highlight,
    markedUnread: room.getAccountData(EventType.MarkedUnread)?.getContent().unread === true,
    muted,
    level: chatLevel(client, room),
    pinned: !!pin,
    pinOrder: typeof pin?.order === "number" ? pin.order : 1,
    archived: !!room.tags["m.lowpriority"],
    encrypted: room.hasEncryptionStateEvent(),
    lastOwn,
    typing: room.getMembers().filter((m) => m.typing && m.userId !== me).map((m) => m.userId),
    online: peerId ? client.getUser(peerId)?.currentlyActive === true || client.getUser(peerId)?.presence === "online" : false,
    memberCount: room.getJoinedMemberCount(),
    isPublic: room.getJoinRule() === JoinRule.Public,
  };
}

/** Up to when others have read, for receipts on a message that isn't in the chat's own list, such as one in a thread. */
function readFurtherBy(room: Room): number {
  const members = room.getJoinedMembers();
  if (members.length > 50) return 0; // There, someone's receipt is nearly always on a message of the chat.
  const listed = room.getLiveTimeline();
  let ts = 0;
  for (const { userId } of members) {
    const receipt = userId !== room.myUserId && room.getReadReceiptForUserId(userId, true);
    if (!receipt || room.getTimelineForEvent(receipt.eventId) === listed) continue;
    ts = Math.max(ts, room.findEventById(receipt.eventId)?.getTs() ?? receipt.data.ts);
  }
  return ts;
}

export function isReadByOthers(room: Room, ev: MatrixEvent): boolean {
  if (readFurtherBy(room) >= ev.getTs()) return true;
  const mark = lastReadByOthers(room);
  if (!mark) return false;
  if (mark === ev) return true;
  const a = mark.getId();
  const b = ev.getId();
  if (!a || !b) return false;
  const order = room.compareEventOrdering(a, b);
  return order !== null ? order >= 0 : mark.getTs() >= ev.getTs();
}

export function sortChats(chats: Map<string, Chat>): string[] {
  // Servers don't say when an invitation came. Without a time it would end up below every chat, where nobody looks.
  const time = (c: Chat) => c.ts || (c.membership === "invite" ? Number.MAX_SAFE_INTEGER : 0);
  return [...chats.values()]
    .filter((c) => c.kind !== "space")
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && a.pinOrder !== b.pinOrder) return a.pinOrder - b.pinOrder;
      return time(b) - time(a);
    })
    .map((c) => c.roomId);
}

function sameChat(a: Chat, b: Chat): boolean {
  return (Object.keys(b) as (keyof Chat)[]).every((k) =>
    k === "typing" ? a.typing.join() === b.typing.join() : a[k] === b[k],
  );
}

/** Keeps the chat list in step with the client. Returns a cleanup function. */
export function watchChats(client: MatrixClient): () => void {
  directs = directMap(client);
  setBlocked(client.getIgnoredUsers());
  const recompute = (ids: Iterable<string>) => {
    const chats = new Map(useChats.getState().chats);
    let changed = false;
    for (const id of ids) {
      const room = client.getRoom(id);
      const next = withHopes(room && !replacedByJoinedRoom(client, room) ? summarizeRoom(client, room) : null, id);
      const prev = chats.get(id);
      if (!next) changed = chats.delete(id) || changed;
      else if (!prev || !sameChat(prev, next)) {
        chats.set(id, next);
        changed = true;
      }
    }
    if (changed) useChats.setState({ chats, order: sortChats(chats) });
  };
  const all = () => client.getRooms().map((r) => r.roomId);
  recompute(all());
  onRoomsChanged(recompute);
  const detach = attachHub(client);
  const onAccountData = (ev: MatrixEvent) => {
    const type = ev.getType();
    if (type === EventType.Direct) directs = directMap(client);
    if (type === EventType.IgnoredUserList) {
      setBlocked(client.getIgnoredUsers());
      PREVIEW_CACHE = new WeakMap();
    }
    if (type === EventType.Direct || type === EventType.PushRules || type === EventType.IgnoredUserList || type === KEYS.savedMessages) all().forEach(bump);
  };
  client.on(ClientEvent.AccountData, onAccountData);
  return () => {
    client.off(ClientEvent.AccountData, onAccountData);
    detach();
    useChats.setState({ chats: new Map(), order: [] });
  };
}

function replacedByJoinedRoom(client: MatrixClient, room: Room): boolean {
  const next = room.currentState.getStateEvents(EventType.RoomTombstone, "")?.getContent().replacement_room as string | undefined;
  return !!next && client.getRoom(next)?.getMyMembership() === KnownMembership.Join;
}

/* ---------- actions ---------- */

export async function setPinned(roomId: string, pinned: boolean): Promise<void> {
  const client = getClient();
  if (!pinned) return atOnce(roomId, { pinned }, () => client.deleteRoomTag(roomId, "m.favourite"));
  const orders = [...useChats.getState().chats.values()].filter((c) => c.pinned).map((c) => c.pinOrder);
  const pinOrder = Math.max(0, Math.min(1, ...orders) / 2);
  await atOnce(roomId, { pinned, pinOrder }, () => client.setRoomTag(roomId, "m.favourite", { order: pinOrder }));
}
export async function reorderPinned(roomIds: string[]): Promise<void> {
  const client = getClient();
  await Promise.all(roomIds.map((id, i) => {
    const pinOrder = (i + 1) / (roomIds.length + 1);
    return atOnce(id, { pinned: true, pinOrder }, () => client.setRoomTag(id, "m.favourite", { order: pinOrder }));
  }));
}
export async function setArchived(roomId: string, archived: boolean): Promise<void> {
  const client = getClient();
  if (!archived) return atOnce(roomId, { archived }, () => client.deleteRoomTag(roomId, "m.lowpriority"));
  const { pinned: wasPinned, ts } = useChats.getState().chats.get(roomId) ?? {};
  await atOnce(roomId, { archived, pinned: false }, async () => {
    // First, so no device sees the chat archived without knowing since when.
    await client.setRoomAccountData(roomId, KEYS.archived as never, { after: ts ?? 0 } as never);
    await client.setRoomTag(roomId, "m.lowpriority", { order: 0.5 });
    if (wasPinned) await client.deleteRoomTag(roomId, "m.favourite");
  });
}
export async function setLevel(roomId: string, level: ChatLevel): Promise<void> {
  const client = getClient();
  const room = client.getRoom(roomId);
  if (room) await atOnce(roomId, { muted: level !== "all", level }, () => setChatLevel(client, room, level));
}
/** The quick way. Mentions still come through, as in Telegram. */
export const setMuted = (roomId: string, muted: boolean): Promise<void> => setLevel(roomId, muted ? "mentions" : "all");

export async function markRead(roomId: string, isPrivate: boolean): Promise<void> {
  const client = getClient();
  const room = client.getRoom(roomId);
  if (!room) return;
  await atOnce(roomId, { unread: 0, highlight: 0, markedUnread: false }, () => sendRead(client, room, isPrivate), useChats.getState().chats.get(roomId)?.ts);
}
async function sendRead(client: MatrixClient, room: Room, isPrivate: boolean): Promise<void> {
  const { roomId } = room;
  if (room.getAccountData(EventType.MarkedUnread)?.getContent().unread) {
    await client.setRoomAccountData(roomId, EventType.MarkedUnread, { unread: false });
  }
  const events = room.getLiveTimeline().getEvents();
  const inChat = [...events].reverse().find((e) => !e.isSending() && e.getId()?.startsWith("$"));
  const stray = straysAfterRead(room, client.getSafeUserId()).at(-1);
  const last = stray && stray.getTs() > (inChat?.getTs() ?? 0) ? stray : inChat;
  // The receipt of the chat alone says nothing about its threads.
  if (!last || (room.getEventReadUpTo(client.getSafeUserId(), true) === last.getId() && !allThreadsUnread(room).all)) return;
  await client.setRoomReadMarkers(roomId, last.getId()!, isPrivate ? undefined : last, isPrivate ? last : undefined);
  release(room);
}
export async function markUnread(roomId: string): Promise<void> {
  await atOnce(roomId, { markedUnread: true }, () => getClient().setRoomAccountData(roomId, EventType.MarkedUnread, { unread: true }));
}

export async function leaveChat(roomId: string): Promise<void> {
  const client = getClient();
  await atOnce(roomId, null, () => client.leave(roomId));
  await client.forget(roomId, true).catch(() => undefined);
  if (directs.has(roomId)) await markDirect(client, roomId, null);
}

export async function acceptInvite(roomId: string): Promise<void> {
  const client = getClient();
  const room = client.getRoom(roomId);
  const inviter = room?.getDMInviter();
  await client.joinRoom(roomId);
  forgetHopes(roomId);
  if (inviter) await markDirect(client, roomId, inviter);
  // Until this shows up here, the chat still looks like an invitation that can be accepted.
  await waitForRoom(client, roomId);
}

const ENCRYPTION_STATE = {
  type: EventType.RoomEncryption,
  state_key: "",
  content: { algorithm: "m.megolm.v1.aes-sha2" },
} as const;

export function findDm(client: MatrixClient, userId: string): string | null {
  const ids = (client.getAccountData(EventType.Direct)?.getContent() as Record<string, string[]> | undefined)?.[userId] ?? [];
  const usable = ids
    .map((id) => client.getRoom(id))
    .filter((r): r is Room => !!r && r.getMyMembership() === "join" && ["join", "invite"].includes(r.getMember(userId)?.membership ?? ""));
  usable.sort((a, b) => b.getLastActiveTimestamp() - a.getLastActiveTimestamp());
  return usable[0]?.roomId ?? null;
}

/** Two quick taps ask for the same thing, not for two chats. */
const asked = new Map<string, Promise<string>>();
function once(key: string, run: () => Promise<string>): Promise<string> {
  const known = asked.get(key);
  if (known) return known;
  const p = run().finally(() => asked.delete(key));
  asked.set(key, p);
  return p;
}

const NEWS_MS = 20_000;
/**
 * That a chat isn't here doesn't mean that there is none: right after a start, or after a while away, this device may not have heard
 * of it yet. Making one then would leave someone with two of the same.
 */
async function surelyNone(find: () => string | null): Promise<string | null> {
  for (let ms = 0; ; ms += 100) {
    const id = find();
    if (id || caughtUp()) return id;
    if (ms >= NEWS_MS) throw new Error(tr`Kite isn't up to date yet. Try again once it is.`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

export const openOrCreateDm = (userId: string) => once(`dm ${userId}`, () => findOrMakeDm(userId));
async function findOrMakeDm(userId: string): Promise<string> {
  const client = getClient();
  const existing = await surelyNone(() => findDm(client, userId));
  if (existing) return existing;
  const { room_id } = await client.createRoom({
    is_direct: true,
    invite: [userId],
    preset: "trusted_private_chat" as never,
    initial_state: [ENCRYPTION_STATE],
  });
  await markDirect(client, room_id, userId);
  await waitForRoom(client, room_id, true);
  return room_id;
}

export const openSavedMessages = () => once("saved", findOrMakeSaved);
async function findOrMakeSaved(): Promise<string> {
  const client = getClient();
  const existing = await surelyNone(() => savedMessagesRoomId(client));
  if (existing) return existing;
  const { room_id } = await client.createRoom({
    name: "Saved Messages",
    preset: "private_chat" as never,
    initial_state: [ENCRYPTION_STATE],
  });
  await client.setAccountData(KEYS.savedMessages as never, { room_id } as never);
  await waitForRoom(client, room_id, true);
  return room_id;
}

export interface CreateChatOptions {
  kind: "group" | "channel" | "space";
  name: string;
  topic?: string;
  avatarMxc?: string;
  invite: string[];
  /** Who can get in: invited people, everyone in the parent space, or anyone. */
  access: "invite" | "space" | "public";
  alias?: string;
  encrypted: boolean;
  parentSpaceId?: string;
}
/** The state event that marks someone as being in a group call. */
export const CALL_MEMBER = "org.matrix.msc3401.call.member";

/**
 * Synapse swaps its whole default `events` map for ours instead of merging the two, so the
 * defaults that keep encryption, history and permissions with the owner have to be repeated here.
 */
export function eventLevels(roomVersion: string, own: Record<string, number>): Record<string, number> {
  const creatorsOutrankAdmins = !(Number(roomVersion) < 12);
  return {
    [EventType.RoomName]: 50,
    [EventType.RoomAvatar]: 50,
    [EventType.RoomCanonicalAlias]: 50,
    [EventType.RoomPowerLevels]: 100,
    [EventType.RoomHistoryVisibility]: 100,
    [EventType.RoomServerAcl]: 100,
    [EventType.RoomEncryption]: 100,
    [EventType.RoomTombstone]: creatorsOutrankAdmins ? 150 : 100,
    ...own,
  };
}

/** Said wherever someone is about to join a space. */
export const SPACE_NOTE = tr`A space keeps groups and channels together. Joining it doesn't add you to its chats: you choose which to join.`;
/** Lets everyone in these spaces join. */
export const spaceRule = (spaceIds: string[]) => ({ join_rule: JoinRule.Restricted, allow: spaceIds.map((room_id) => ({ type: RestrictedAllowType.RoomMembership, room_id })) });
/** The spaces a chat is listed in, as far as this account can see. */
export const spacesOf = (roomId: string): Room[] => [...useChats.getState().chats.values()].filter((c) => c.kind === "space" && c.membership === "join").map((c) => getClient().getRoom(c.roomId)!).filter((s) => spaceChildren(s).includes(roomId));

export async function createChat(o: CreateChatOptions): Promise<string> {
  const client = getClient();
  const roomVersion = (await client.getCapabilities().catch(() => null))?.["m.room_versions"]?.default ?? "1";
  const isPublic = o.access === "public";
  const initial_state: { type: string; state_key: string; content: object }[] = [];
  if (o.encrypted && !isPublic && o.kind !== "space") initial_state.push({ ...ENCRYPTION_STATE });
  if (o.avatarMxc) initial_state.push({ type: EventType.RoomAvatar, state_key: "", content: { url: o.avatarMxc } });
  if (o.parentSpaceId && o.access === "space") initial_state.push({ type: EventType.RoomJoinRules, state_key: "", content: spaceRule([o.parentSpaceId]) });
  const { room_id } = await client.createRoom({
    name: o.name,
    topic: o.topic || undefined,
    invite: o.invite,
    preset: (isPublic ? "public_chat" : "private_chat") as never,
    visibility: (isPublic ? "public" : "private") as never,
    room_alias_name: isPublic && o.alias ? o.alias : undefined,
    creation_content: o.kind === "space" ? { type: "m.space" } : undefined,
    initial_state: initial_state as never,
    power_level_content_override:
      o.kind === "channel" ? { events_default: 50, events: eventLevels(roomVersion, { [EventType.Reaction]: 0, [EventType.RoomPinnedEvents]: 50 }) }
      : o.kind === "space" ? { events_default: 100 }
      : { events: eventLevels(roomVersion, { [CALL_MEMBER]: 0 }) },
  });
  if (o.parentSpaceId) await addToSpace(o.parentSpaceId, room_id);
  await waitForRoom(client, room_id, initial_state.some((e) => e.type === EventType.RoomEncryption));
  return room_id;
}

export const canJoinGroupCall = (room: Room) => room.currentState.maySendStateEvent(CALL_MEMBER, room.myUserId);

/** True when an admin can call but ordinary members couldn't join, which is how most Matrix groups start out. */
export function callsNeedOpening(room: Room): boolean {
  const l = room.currentState.getStateEvents(EventType.RoomPowerLevels, "")?.getContent();
  if (!l || !room.currentState.maySendStateEvent(EventType.RoomPowerLevels, room.myUserId)) return false;
  return (l.events?.[CALL_MEMBER] ?? l.state_default ?? 50) > (l.users_default ?? 0);
}
export async function openCallsToMembers(room: Room): Promise<void> {
  const l = room.currentState.getStateEvents(EventType.RoomPowerLevels, "")!.getContent();
  await getClient().sendStateEvent(room.roomId, EventType.RoomPowerLevels, { ...l, events: { ...l.events, [CALL_MEMBER]: l.users_default ?? 0 } } as never, "");
}

/** The spaces this account may add chats to. */
export const spacesToFill = (): Chat[] => [...useChats.getState().chats.values()].filter((c) => c.kind === "space" && c.membership === "join" && !!getClient().getRoom(c.roomId)?.currentState.maySendStateEvent(EventType.SpaceChild, getClient().getSafeUserId())).sort((a, b) => a.name.localeCompare(b.name));
export async function addToSpace(spaceId: string, roomId: string): Promise<void> {
  const client = getClient();
  await client.sendStateEvent(spaceId, EventType.SpaceChild, { via: [client.getDomain()!] }, roomId);
}
export async function removeFromSpace(spaceId: string, roomId: string): Promise<void> {
  await getClient().sendStateEvent(spaceId, EventType.SpaceChild, {}, roomId);
}
export function spaceChildren(space: Room): string[] {
  return space.currentState
    .getStateEvents(EventType.SpaceChild)
    .filter((e) => Array.isArray(e.getContent().via) && e.getContent().via.length)
    .map((e) => e.getStateKey()!);
}

/** The server has made the chat, but this device hasn't heard of it. Trying again would make a second one. */
export class RoomLate extends Error {
  constructor(readonly roomId: string) {
    super(tr`It's created, but the server is slow to show it. It will appear in your chats.`);
  }
}
/** With `encrypted` the chat is only there once it's known to be, so that nobody writes in it before. */
export function waitForRoom(client: MatrixClient, roomId: string, encrypted = false, timeoutMs = 20_000): Promise<Room> {
  const ready = () => {
    const r = client.getRoom(roomId);
    return r?.getMyMembership() === KnownMembership.Join && (!encrypted || r.hasEncryptionStateEvent()) ? r : null;
  };
  const now = ready();
  if (now) return Promise.resolve(now);
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let asked = started;
    const timer = setInterval(() => {
      const r = ready();
      if (!r && Date.now() - asked > 3000) {
        asked = Date.now();
        pokeSync();
      }
      if (!r && Date.now() - started < timeoutMs) return;
      clearInterval(timer);
      if (r) resolve(r);
      else reject(new RoomLate(roomId));
    }, 100);
  });
}

export const joinByAddress = (address: string, via?: string[]) => once(`join ${address}`, async () => {
  const client = getClient();
  const room = await client.joinRoom(address, { viaServers: via });
  forgetHopes(room.roomId);
  await waitForRoom(client, room.roomId);
  return room.roomId;
});

export function serversFor(room: Room): string[] {
  const counts = new Map<string, number>();
  for (const m of room.getJoinedMembers()) {
    const server = m.userId.slice(m.userId.indexOf(":") + 1);
    counts.set(server, (counts.get(server) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([s]) => s);
}
export function chatLink(room: Room, eventId?: string): string {
  const id = room.getCanonicalAlias() ?? room.roomId;
  const via = id.startsWith("!") ? `?${serversFor(room).map((s) => `via=${encodeURIComponent(s)}`).join("&")}` : "";
  return `https://matrix.to/#/${encodeURIComponent(id)}${eventId ? `/${encodeURIComponent(eventId)}` : ""}${via}`;
}
