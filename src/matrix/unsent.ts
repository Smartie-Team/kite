import { ClientEvent, EventStatus, EventType, RoomEvent, SyncState, type IEvent, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { isCallEvent, isMessageLike, waitsForNetwork } from "./events";

/** Transactions that someone else tries again, see move.ts. */
export const retried = new Set<string>();

/** Reactions, votes, deletions and the like. When one can't be sent, nothing on the screen offers to try again. */
const hidden = (ev: MatrixEvent) => !isMessageLike(ev) && !isCallEvent(ev) && !ev.isRelation("m.replace");
/** What may still go out by itself a little later. The state of a thread may not: someone may have decided otherwise since. */
const lasting = (ev: MatrixEvent) => !hidden(ev) || ev.getType() === EventType.Reaction || ev.isRedaction();

/**
 * The SDK writes down what's being sent, and after a start it takes all of it for failed. That's wrong for events that
 * have an ID from the server: they arrived, and only the news of it was missing when iOS stopped the app.
 */
export const onlyUnsent = (events: Partial<IEvent>[]) => events.filter((e) => !e.event_id?.startsWith("$"));

/** Takes an event that has arrived off the list of those on their way. The real one is in the chat's history. */
function settle(room: Room, ev: MatrixEvent): void {
  const id = ev.getId()!;
  room.removePendingEvent(id);
  room.emit(RoomEvent.LocalEchoUpdated, ev, room, id, ev.status);
}
const arrived = (room: Room, ev: MatrixEvent) => {
  const same = (e: MatrixEvent) => e !== ev && (e.getId() === ev.getId() || (!!ev.getTxnId() && e.getUnsigned().transaction_id === ev.getTxnId()));
  return room.getLiveTimeline().getEvents().some(same) || room.getThreads().some((t) => t.liveTimeline.getEvents().some(same));
};

/** Sends it again under the same transaction, so a server that already has it doesn't take it twice. */
export async function resend(client: MatrixClient, room: Room, ev: MatrixEvent): Promise<void> {
  if (arrived(room, ev)) return settle(room, ev);
  await client.resendEvent(ev, room);
  if (room.getPendingEvents().includes(ev) && arrived(room, ev)) settle(room, ev);
}

const AGAIN_MS = 30_000;
/** By then the server has told us about everything we sent, unless it left a gap. */
const ECHO_MS = 15_000;

/**
 * Looks after events that are on their way. What failed because of the network goes out once it's back, also after a
 * restart. What the server refused stays: a message shows that and can be sent again or deleted, while a reaction would
 * show nothing, so it's dropped.
 */
export function watchUnsent(client: MatrixClient): () => void {
  const tried = new WeakMap<MatrixEvent, number>();
  const sentAt = new WeakMap<MatrixEvent, number>();
  const busy = new Set<string>();
  const ours = (ev: MatrixEvent) => !retried.has(ev.getTxnId() ?? "");

  const goOn = async (room: Room) => {
    if (busy.has(room.roomId)) return;
    busy.add(room.roomId);
    try {
      for (const ev of [...room.getPendingEvents()]) {
        if (ev.status === EventStatus.SENT) {
          const at = sentAt.get(ev);
          if (!at) sentAt.set(ev, Date.now());
          else if (Date.now() - at > ECHO_MS) settle(room, ev);
        }
        if (ev.status !== EventStatus.NOT_SENT || !ours(ev)) continue;
        if (arrived(room, ev)) settle(room, ev);
        else if (lasting(ev) && waitsForNetwork(ev)) {
          if (Date.now() - (tried.get(ev) ?? 0) < AGAIN_MS) continue;
          tried.set(ev, Date.now());
          await resend(client, room, ev).catch((e: unknown) => console.warn("Still couldn't send", e));
        } else if (hidden(ev)) client.cancelPendingEvent(ev);
      }
    } finally {
      busy.delete(room.roomId);
    }
  };
  const sweep = () => client.getRooms().forEach((room) => room.getPendingEvents().length && void goOn(room));
  const onSync = (state: SyncState, _old: SyncState | null, data?: { fromCache?: boolean }) => {
    if ((state === SyncState.Syncing || state === SyncState.Prepared) && !data?.fromCache) sweep();
  };
  // Whoever sent it hears of the failure first.
  const onEcho = (ev: MatrixEvent) => void (ev.status === EventStatus.NOT_SENT && setTimeout(() => {
    if (ev.status === EventStatus.NOT_SENT && ours(ev) && hidden(ev) && !(lasting(ev) && waitsForNetwork(ev))) client.cancelPendingEvent(ev);
  }));
  client.on(ClientEvent.Sync, onSync);
  client.on(RoomEvent.LocalEchoUpdated, onEcho);
  const now = client.getSyncState();
  if (now) onSync(now, null, client.getSyncStateData() ?? undefined);
  return () => {
    client.off(ClientEvent.Sync, onSync);
    client.off(RoomEvent.LocalEchoUpdated, onEcho);
  };
}
