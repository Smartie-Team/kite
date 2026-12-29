import { EventStatus, EventTimelineSet, EventType, KnownMembership, MatrixEvent, Room, RoomState, type MatrixClient } from "matrix-js-sdk";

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
