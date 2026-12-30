/**
 * Turns matrix-js-sdk's many event emitters into one per-room "something changed" signal.
 * Bumps are batched per frame so a sync that touches 50 events costs one render.
 */
import {
  BeaconEvent,
  ClientEvent,
  MatrixEventEvent,
  PollEvent,
  RoomEvent,
  RoomMemberEvent,
  RoomStateEvent,
  ThreadEvent,
  UserEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from "matrix-js-sdk";
import { useSyncExternalStore } from "react";

type Listener = () => void;
const GLOBAL = "*";
const listeners = new Map<string, Set<Listener>>();
const versions = new Map<string, number>();
const dirty = new Set<string>();
let scheduled = false;
let batchListener: ((roomIds: Set<string>) => void) | null = null;

function flush(): void {
  scheduled = false;
  if (!dirty.size) return;
  const batch = new Set(dirty);
  dirty.clear();
  batchListener?.(batch);
  for (const id of [...batch, GLOBAL]) {
    versions.set(id, (versions.get(id) ?? 0) + 1);
    listeners.get(id)?.forEach((l) => l());
  }
}

export function bump(roomId: string | undefined | null): void {
  if (!roomId) return;
  dirty.add(roomId);
  if (scheduled) return;
  scheduled = true;
  // Hidden pages don't get animation frames, but badges and notifications must still update.
  if (document.visibilityState === "visible") requestAnimationFrame(flush);
  else setTimeout(flush, 50);
}

// Whoever leaves takes the next frame along, and until they're back there would be no news about anything.
document.addEventListener("visibilitychange", () => document.hidden && scheduled && setTimeout(flush, 50));

export function onRoomsChanged(cb: (roomIds: Set<string>) => void): void {
  batchListener = cb;
}

function subscribe(id: string, l: Listener): () => void {
  let set = listeners.get(id);
  if (!set) listeners.set(id, (set = new Set()));
  set.add(l);
  return () => void set.delete(l);
}

/** Re-renders the caller whenever anything in the room changes. Returns a number usable as a memo dependency. */
export function useRoomTick(roomId: string | undefined): number {
  return useSyncExternalStore(
    (l) => (roomId ? subscribe(roomId, l) : () => undefined),
    () => (roomId ? (versions.get(roomId) ?? 0) : 0),
  );
}
/** Re-renders on any change to any room. Use sparingly. */
export function useGlobalTick(): number {
  return useSyncExternalStore(
    (l) => subscribe(GLOBAL, l),
    () => versions.get(GLOBAL) ?? 0,
  );
}

export function attachHub(client: MatrixClient): () => void {
  const byRoom = (room?: Room | null) => bump(room?.roomId);
  const byEvent = (ev: MatrixEvent) => bump(ev.getRoomId());
  const offs: (() => void)[] = [];
  const on = (event: string, handler: (...args: never[]) => void) => {
    client.on(event as never, handler as never);
    offs.push(() => client.off(event as never, handler as never));
  };

  on(ClientEvent.Room, byRoom);
  on(ClientEvent.DeleteRoom, (id: string) => bump(id));
  on(ClientEvent.AccountData, () => bump(GLOBAL));
  on(RoomEvent.Timeline, (_ev: MatrixEvent, room?: Room) => byRoom(room));
  on(RoomEvent.TimelineReset, byRoom);
  on(RoomEvent.LocalEchoUpdated, (_ev: MatrixEvent, room: Room) => byRoom(room));
  on(RoomEvent.Redaction, (_ev: MatrixEvent, room: Room) => byRoom(room));
  on(RoomEvent.RedactionCancelled, (_ev: MatrixEvent, room: Room) => byRoom(room));
  on(RoomEvent.Receipt, (_ev: MatrixEvent, room: Room) => byRoom(room));
  on(RoomEvent.Tags, (_ev: MatrixEvent, room: Room) => byRoom(room));
  on(RoomEvent.AccountData, (_ev: MatrixEvent, room: Room) => byRoom(room));
  on(RoomEvent.Name, byRoom);
  on(RoomEvent.MyMembership, byRoom);
  on(RoomStateEvent.Events, byEvent);
  on(RoomStateEvent.Members, byEvent);
  on(RoomMemberEvent.Typing, (_ev: MatrixEvent, m: { roomId: string }) => bump(m.roomId));
  on(MatrixEventEvent.Decrypted, byEvent);
  on(MatrixEventEvent.Replaced, byEvent);
  on(BeaconEvent.LivenessChange, (_live: boolean, b: { roomId: string }) => bump(b.roomId));
  on(UserEvent.Presence, (_ev: MatrixEvent, user: { userId: string }) => {
    for (const room of client.getRooms()) {
      if (room.getInvitedAndJoinedMemberCount() <= 2 && room.getMember(user.userId)) bump(room.roomId);
    }
  });
  // The client doesn't re-emit these, so listen on each room directly.
  const attached = new Set<Room>();
  const onAdded = (room: Room) => {
    if (attached.has(room)) return;
    attached.add(room);
    const h = () => byRoom(room);
    for (const event of [RoomEvent.UnreadNotifications, ThreadEvent.New, ThreadEvent.Update, ThreadEvent.NewReply, ThreadEvent.Delete, PollEvent.New]) {
      room.on(event as never, h as never);
      offs.push(() => room.off(event as never, h as never));
    }
  };
  client.getRooms().forEach(onAdded);
  on(ClientEvent.Room, onAdded);

  return () => offs.forEach((off) => off());
}
