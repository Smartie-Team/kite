import { Direction, EventStatus, EventTimelineSet, EventType, KnownMembership, MatrixClient, MatrixEvent, Room, RoomState, type EventTimeline, type ReceiptType } from "matrix-js-sdk";
import { Thread, THREAD_RELATION_TYPE, ThreadEvent } from "matrix-js-sdk/lib/models/thread";
import { showsReading } from "./events";

/**
 * After a gap in a chat the SDK goes on with a copy of the room's state, made one type of event at a time. When the
 * server listed the members and the power levels before the room's creation, the copy left everyone at level 0, and
 * nobody could change the group. Setting the levels again once everything is there puts that right.
 */
const clone = RoomState.prototype.clone;
RoomState.prototype.clone = function (this: RoomState) {
  const copy = clone.call(this);
  const levels = copy.getStateEvents(EventType.RoomPowerLevels, "");
  if (levels) copy.setStateEvents([levels]);
  return copy;
};

/**
 * The SDK takes the edit that a server attaches to a message as it is. A server could so put its own words into an encrypted
 * message. Only the author may edit a message, and an encrypted one only with an encrypted edit. Ours isn't encrypted yet
 * while it's on its way.
 */
const makeReplaced = MatrixEvent.prototype.makeReplaced;
MatrixEvent.prototype.makeReplaced = function (this: MatrixEvent, edit?: MatrixEvent) {
  if (edit && (edit.getSender() !== this.getSender() || (this.isEncrypted() && !edit.isEncrypted() && edit.status === null))) return;
  makeReplaced.call(this, edit);
};

/**
 * While anything in a chat couldn't be sent, the SDK refuses to send whatever comes after it, down to a reaction. People
 * expect one failed message to be that message's problem. Only what points at an unsent event still has to wait for it.
 */
const addPendingEvent = Room.prototype.addPendingEvent;
Room.prototype.addPendingEvent = function (this: Room, event: MatrixEvent, txnId: string) {
  const target = event.getAssociatedId();
  if (event.status !== EventStatus.SENDING || target?.startsWith("~")) return addPendingEvent.call(this, event, txnId);
  // The refusal is the only thing in there that sets the status.
  event.setStatus = () => undefined;
  try {
    addPendingEvent.call(this, event, txnId);
  } finally {
    delete (event as Partial<MatrixEvent>).setStatus;
  }
};

/**
 * The SDK takes whatever someone does in a chat as a sign that they've read all of it. An old message edited on the phone, a
 * reaction or a new name in one's profile made everything read here.
 */
const inside = Room.prototype as unknown as { addLiveEvent(this: Room, event: MatrixEvent, options: unknown): void };
const { addLiveEvent } = inside;
const addReceipt = Room.prototype.addReceipt;
let madeUp = true;
inside.addLiveEvent = function (event, options) {
  madeUp = event.getSender() !== this.myUserId || showsReading(event);
  try {
    addLiveEvent.call(this, event, options);
  } finally {
    madeUp = true;
  }
};
Room.prototype.addReceipt = function (this: Room, event: MatrixEvent, synthetic = false) {
  if (madeUp || !synthetic) addReceipt.call(this, event, synthetic);
};

/**
 * Loading older replies does the same: with a reaction of one's own among them, the thread was read up to there. What someone
 * did read is told from that by `asRead`.
 */
const { addLocalEchoReceipt } = Room.prototype;
const { sendReceipt } = MatrixClient.prototype;
let meant = false;
export function asRead<T>(tell: () => T): T {
  meant = true;
  try {
    return tell();
  } finally {
    meant = false;
  }
}
Room.prototype.addLocalEchoReceipt = function (this: Room, userId: string, event: MatrixEvent, ...rest: [ReceiptType, boolean?]) {
  if (meant || userId !== this.myUserId || showsReading(event)) addLocalEchoReceipt.call(this, userId, event, ...rest);
};
MatrixClient.prototype.sendReceipt = function (this: MatrixClient, ...args: Parameters<typeof sendReceipt>) {
  return asRead(() => sendReceipt.apply(this, args));
};

/**
 * After a gap the SDK looks whether it already has one of the new events. If so it takes what's before that for known and drops
 * it. It also looked into threads, which load their newest replies by themselves. So when a thread was faster than the news, as
 * it often is when Kite starts, everything written in the chat before that reply was gone, without a trace of a gap.
 */
const { getTimelineForEvent, updatePendingEvent } = Room.prototype;
let sending = false;
Room.prototype.getTimelineForEvent = function (this: Room, eventId: string) {
  return sending ? getTimelineForEvent.call(this, eventId) : this.getUnfilteredTimelineSet().getTimelineForEvent(eventId);
};
// This one does have to know about replies.
Room.prototype.updatePendingEvent = function (this: Room, ...args: Parameters<typeof updatePendingEvent>) {
  sending = true;
  try {
    updatePendingEvent.apply(this, args);
  } finally {
    sending = false;
  }
};

/**
 * When the message a thread starts with came after its replies, as it does while a chat is loaded backwards, the SDK put it at
 * the end of the thread. Replies loaded later went in front of it, too. It's always the first.
 */
const { addEventToTimeline, addEventsToTimeline } = EventTimelineSet.prototype;
EventTimelineSet.prototype.addEventToTimeline = function (this: EventTimelineSet, event: MatrixEvent, line: EventTimeline, options: Parameters<typeof addEventToTimeline>[2]) {
  const first = event.getId() === this.thread?.id;
  addEventToTimeline.call(this, event, line, first ? { ...options, toStartOfTimeline: true } : options);
};
EventTimelineSet.prototype.addEventsToTimeline = function (this: EventTimelineSet, ...args: Parameters<typeof addEventsToTimeline>) {
  const [, toStart, , line] = args;
  // An answer for what was there before a reset. The SDK sewed the old and the new together, and everything showed twice.
  if (!this.getTimelines().includes(line)) return;
  const root = this.thread && toStart ? line.getEvents().find((e) => e.getId() === this.thread!.id) : undefined;
  if (root) this.removeEvent(root.getId()!);
  addEventsToTimeline.apply(this, args);
  if (root && !this.findEventById(root.getId()!)) this.addEventToTimeline(root, line, { toStartOfTimeline: true, fromCache: false, addToState: false });
};

/** What Kite has to change in the SDK's threads, some of it private. */
interface ThreadInside {
  readonly id: string;
  readonly timeline: MatrixEvent[];
  readonly liveTimeline: EventTimeline;
  replyCount: number;
  emit(this: ThreadInside, event: string, ...args: unknown[]): boolean;
  initialEventsFetched: boolean;
  initalEventFetchProm?: Promise<unknown>;
  processRootEventPromise?: Promise<void>;
  replayEvents: MatrixEvent[] | null;
  resetLiveTimeline(this: ThreadInside): Promise<void>;
  updateThreadMetadata(): Promise<void>;
  rootEvent?: MatrixEvent;
  lastEvent?: MatrixEvent;
  readonly room: Room;
  fetchRootEvent(this: ThreadInside): Promise<void>;
  processEvent(event?: MatrixEvent): Promise<void>;
  shouldSendLocalEchoReceipt(this: Thread, sender: string, event: MatrixEvent): boolean;
}
const inThread = Thread.prototype as unknown as ThreadInside;

/**
 * After a gap in a chat the SDK cut each of its threads in two and joined them badly: the newest part stayed empty, so a
 * thread that was open to its end was neither up to date nor read. A thread is one request away, so it's loaded afresh.
 */
inThread.resetLiveTimeline = async function () {
  // Otherwise it's on its way already.
  if (!this.initialEventsFetched) return;
  this.initialEventsFetched = false;
  this.initalEventFetchProm = undefined;
  this.processRootEventPromise = undefined;
  this.replayEvents = [];
  // What fails is tried again, see threadLoad.ts.
  await this.updateThreadMetadata().catch(() => undefined);
};

/**
 * When a reply is deleted while its thread loads, the server has already left it out of its number, and the SDK takes off
 * one more. At zero it threw the thread away, with the replies that were still there.
 */
const { emit, updateThreadMetadata } = inThread;
const alive = (thread: ThreadInside) => [...thread.timeline, ...(thread.replayEvents ?? [])].filter((e) => e.getId() !== thread.id && !e.isSending() && !e.isRedacted() && e.isRelation(THREAD_RELATION_TYPE.name));
inThread.emit = function (event, ...args) {
  // While it loads nobody can tell whether anything is left.
  if (event !== ThreadEvent.Delete || (this.initialEventsFetched && !alive(this).length)) return emit.call(this, event, ...args);
  void (async () => {
    await this.processRootEventPromise;
    await this.initalEventFetchProm;
  })().catch(() => undefined).then(async () => {
    this.initialEventsFetched = true;
    await this.resetLiveTimeline();
    if (this.initialEventsFetched && !this.replyCount && !alive(this).length) emit.call(this, event, ...args);
  });
  return true;
};
inThread.updateThreadMetadata = async function () {
  await updateThreadMetadata.call(this);
  // With the whole thread here there's no need to guess.
  if (this.initialEventsFetched && !this.liveTimeline.getPaginationToken(Direction.Backward) && !this.liveTimeline.getNeighbouringTimeline(Direction.Backward)) this.replyCount = new Set(alive(this).map((e) => e.getId())).size || this.replyCount;
};
/**
 * The SDK adds what the server says about a message to what was known. When a thread's last reply had been deleted the server
 * said nothing about a thread any more, so what was known stayed, with the deleted reply as the newest one.
 */
inThread.fetchRootEvent = async function () {
  type Relations = { "m.thread"?: { latest_event?: { event_id?: string } } };
  const { client, roomId } = this.room;
  // Without an answer what's known stays.
  const raw = await client.fetchRoomEvent(roomId, this.id).catch((e: unknown) => void console.warn("Could not ask for the first message of a thread", e));
  if (raw) {
    this.rootEvent = client.getEventMapper()(raw);
    const { "m.thread": old, ...rest } = (this.rootEvent.getUnsigned()["m.relations"] ?? {}) as Relations;
    if (old && !(raw.unsigned?.["m.relations"] as Relations | undefined)?.["m.thread"]) {
      this.rootEvent.setUnsigned({ ...this.rootEvent.getUnsigned(), "m.relations": rest as never });
      if (this.lastEvent?.getId() === old.latest_event?.event_id) this.lastEvent = undefined;
      this.replyCount = 0;
    }
  }
  await this.processEvent(this.rootEvent);
};
const { shouldSendLocalEchoReceipt } = inThread;
inThread.shouldSendLocalEchoReceipt = function (sender, event) {
  return (sender !== this.room.myUserId || showsReading(event)) && shouldSendLocalEchoReceipt.call(this, sender, event);
};

/**
 * A thread asks the server for its messages by itself. When it got one that way before the news of it arrived, the SDK
 * added our own copy next to it, and the message was there twice.
 */
const handleRemoteEcho = EventTimelineSet.prototype.handleRemoteEcho;
EventTimelineSet.prototype.handleRemoteEcho = function (this: EventTimelineSet, event: MatrixEvent, oldId: string, newId: string) {
  if (!this.eventIdToTimeline(oldId) && this.eventIdToTimeline(newId)) return;
  handleRemoteEcho.call(this, event, oldId, newId);
};

/**
 * For a reaction to a message that isn't here, or an edit of it, the SDK asked the server for that message and dealt with
 * no other news until it came. On a connection that had died that took up to a minute for each, in which Kite looked as if
 * nothing was new. What belongs to a message is kept until the message is loaded, so there's nothing to wait for.
 */
const addLiveEvents = Room.prototype.addLiveEvents;
Room.prototype.addLiveEvents = async function (this: Room, events: MatrixEvent[], options: Parameters<typeof addLiveEvents>[1]) {
  if (options.fromCache) return addLiveEvents.call(this, events, options);
  const roots = new Set(events.map((e) => e.threadRootId).filter((id) => id !== undefined));
  const loose = new Set(events.filter((e) => {
    if (!e.isRelation()) return false;
    const { shouldLiveInRoom, shouldLiveInThread } = this.eventShouldLiveIn(e, events, roots);
    return !shouldLiveInRoom && !shouldLiveInThread;
  }));
  await addLiveEvents.call(this, events.filter((e) => !loose.has(e)), options);
  // As if they came from what's stored: then it doesn't ask.
  if (loose.size) await addLiveEvents.call(this, [...loose], { ...options, fromCache: true });
};

/** Without a room's creation or its power levels nobody seems to be allowed anything. Asks the server for what's missing. */
const asked = new WeakSet<Room>();
export async function mendStates(client: MatrixClient): Promise<void> {
  const broken = client.getRooms().filter((r) => !asked.has(r) && r.getMyMembership() === KnownMembership.Join && [EventType.RoomCreate, EventType.RoomPowerLevels].some((t) => !r.currentState.getStateEvents(t, "")));
  for (const room of broken) {
    asked.add(room);
    try {
      const events = (await client.roomState(room.roomId)).map(client.getEventMapper());
      room.currentState.setUnknownStateEvents(events.filter((e) => e.getType() !== EventType.RoomMember));
      const levels = room.currentState.getStateEvents(EventType.RoomPowerLevels, "");
      if (levels) room.currentState.setStateEvents([levels]);
    } catch (e) {
      asked.delete(room);
      console.warn("Could not ask for the state of a room", e);
    }
  }
}

/**
 * Replies that turn up while a chat loads what it missed are dropped by the SDK. It counts on the message they belong to
 * having come along. If that one was here before the gap, nothing under it led to its new thread.
 */
const { partitionThreadedEvents } = Room.prototype;
Room.prototype.partitionThreadedEvents = function (this: Room, events: MatrixEvent[]) {
  const parts = partitionThreadedEvents.call(this, events);
  const roots = new Set(parts[1].filter((e) => e.isRelation("m.thread") && !e.isRedacted()).map((e) => e.threadRootId!));
  // Not before the page is in its place.
  queueMicrotask(() => roots.forEach((id) => {
    const root = this.getThread(id) ? undefined : this.findEventById(id);
    if (root) this.createThread(id, root, [], true);
  }));
  return parts;
};

interface Backend {
  encryptEvent(event: MatrixEvent, room: Room): Promise<void>;
  onCryptoEvent(room: Room, event: MatrixEvent): Promise<void>;
}
/**
 * The SDK can only encrypt for a chat after a sync has told its encryption about it. Kite also learns the state of a chat
 * in other ways, see mendStates, and whoever wrote in that moment got "Not sent". So a chat that isn't set up yet is set up
 * when its first message goes out.
 */
export function readyToEncrypt(client: MatrixClient): void {
  const backend = (client as unknown as { cryptoBackend?: Backend }).cryptoBackend;
  if (!backend) return;
  const encrypt = backend.encryptEvent.bind(backend);
  backend.encryptEvent = async (event, room) => {
    try {
      await encrypt(event, room);
    } catch (e) {
      const setup = room.currentState.getStateEvents(EventType.RoomEncryption, "");
      if (!/unconfigured room/.test(String(e)) || !setup) throw e;
      await backend.onCryptoEvent(room, setup);
      await encrypt(event, room);
    }
  };
}

const answers = new WeakMap<Room, Promise<boolean>>();
/**
 * Whether what's sent here has to be encrypted. A server can tell about a new chat in parts, and that it's encrypted may come
 * a moment after the chat itself. The SDK takes a chat it knows nothing of for an open one, so what was written in that moment
 * went out for the server to read. So before anything goes out in the clear, the server is asked once. Without an answer
 * nothing goes out.
 */
export async function mustEncrypt(client: MatrixClient, room: Room): Promise<boolean> {
  if (room.hasEncryptionStateEvent() || (await client.getCrypto()?.isEncryptionEnabledInRoom(room.roomId))) return true;
  let answer = answers.get(room);
  if (!answer) {
    answer = ask(client, room);
    answers.set(room, answer);
    answer.catch(() => answers.delete(room));
  }
  // It may have been turned on while the answer was on its way.
  return (await answer) || room.hasEncryptionStateEvent();
}
async function ask(client: MatrixClient, room: Room): Promise<boolean> {
  try {
    await client.getStateEvent(room.roomId, EventType.RoomEncryption, "");
  } catch (e) {
    if ((e as { errcode?: string }).errcode === "M_NOT_FOUND") return false;
    throw e;
  }
  const events = (await client.roomState(room.roomId)).map(client.getEventMapper());
  room.currentState.setUnknownStateEvents(events.filter((e) => e.getType() === EventType.RoomEncryption));
  return true;
}
interface Sender {
  shouldEncryptEventForRoom(event: MatrixEvent, room: Room): Promise<boolean>;
}
/** Has the SDK ask, too. Reactions and deletions are never encrypted in Matrix. */
export function neverInTheClear(client: MatrixClient): void {
  const sender = client as unknown as Sender;
  const should = sender.shouldEncryptEventForRoom.bind(client);
  sender.shouldEncryptEventForRoom = async (event, room) =>
    (await should(event, room)) || (!event.isEncrypted() && event.getType() !== EventType.Reaction && !event.isRedaction() && mustEncrypt(client, room));
}

/**
 * Tuwunel up to 2.1.1 says that there's more to come even on the last page of a thread. So a thread that was all here looked
 * cut off, without its first message, and its unread replies couldn't be told from deleted ones. It's all here when the page
 * wasn't full and has as many replies as the server counts, or when nothing follows.
 */
const { fetchRelations } = MatrixClient.prototype;
/** What the SDK asks for when it's not told how much. */
const PAGE = 30;
MatrixClient.prototype.fetchRelations = async function (this: MatrixClient, ...args: Parameters<typeof fetchRelations>) {
  const [roomId, threadId, relation, type, { dir, limit = PAGE, from } = {}] = args;
  // Only what opens a thread: everything that belongs to its first message, newest first.
  if (from || relation || type || dir !== Direction.Backward) return fetchRelations.apply(this, args);
  const isReply = (e: { content?: object }) => (e.content as { "m.relates_to"?: { rel_type?: string } } | undefined)?.["m.relates_to"]?.rel_type === THREAD_RELATION_TYPE.name;
  // The SDK names no number, and Synapse then sends five. With five reactions to the first message the thread seemed empty.
  const page = await fetchRelations.call(this, roomId, threadId, relation, type, { ...args[4], limit });
  let last = page.chunk.length;
  const count = () => this.getRoom(roomId)?.getThread(threadId)?.rootEvent?.getServerAggregatedRelation<{ count: number }>(THREAD_RELATION_TYPE.name)?.count;
  // Without a single reply there's nothing to go by, so look further. An empty page is the end, whatever the server says.
  // Also when a page wasn't full, unless all replies are here. What the server counted may be from before some were deleted.
  for (let i = 0; i < 5 && page.next_batch; i++) {
    const replies = page.chunk.filter(isReply).length;
    if (replies && last >= limit) break;
    if (last < limit && replies && replies >= (count() ?? Infinity)) {
      delete page.next_batch;
      break;
    }
    const more = await fetchRelations.call(this, roomId, threadId, relation, type, { ...args[4], limit, from: page.next_batch });
    page.chunk.push(...more.chunk);
    last = more.chunk.length;
    page.next_batch = last ? more.next_batch : undefined;
  }
  return page;
};
