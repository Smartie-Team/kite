/**
 * Tells the server what has been read. The count on this device goes down at once: the server repeats it only in its next
 * answer, and after a while in the background that one can be long in coming. A receipt that didn't get through is written
 * down and goes out later, also after a restart. So does one from before the server has said what's new, because some servers
 * take everything in a thread as read with any receipt, also what this device hasn't heard of.
 */
import { ClientEvent, Method, NotificationCountType, SyncState, type MatrixClient, type MatrixEvent, type ReceiptType, type Room, threadIdForReceipt } from "matrix-js-sdk";
import { upToDate } from "./client";
import { unreadAfter } from "./rooms";
import { asRead } from "./sdkFixes";

export interface Waiting { roomId: string; threadId: string; eventId: string; type: ReceiptType }
export const receiptsKey = (userId: string) => `kite.receipts.${userId}`;
const read = (key: string): Waiting[] => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "[]") as Waiting[];
  } catch {
    return [];
  }
};
const same = (a: Waiting, b: Waiting) => a.roomId === b.roomId && a.threadId === b.threadId;
const write = (key: string, list: Waiting[]) => (list.length ? localStorage.setItem(key, JSON.stringify(list)) : localStorage.removeItem(key));

/** What the server refuses won't be accepted later either. */
const refused = (e: unknown) => {
  const status = (e as { httpStatus?: number }).httpStatus ?? 0;
  return status >= 400 && status < 500 && status !== 429;
};

export async function sendReceipt(client: MatrixClient, room: Room, ev: MatrixEvent, type: ReceiptType): Promise<void> {
  const key = receiptsKey(client.getSafeUserId());
  // Not simply the thread of the event: a reaction to the message a thread starts with belongs to the chat.
  const threadId = threadIdForReceipt(ev);
  const w: Waiting = { roomId: room.roomId, threadId, eventId: ev.getId()!, type };
  write(key, [...read(key).filter((x) => !same(x, w)), w]);
  const done = () => write(key, read(key).filter((x) => !(same(x, w) && x.eventId === w.eventId)));
  if (!upToDate()) {
    asRead(() => room.addLocalEchoReceipt(client.getSafeUserId(), ev, type));
    return lower(room, threadId);
  }
  const sent = client.sendReadReceipt(ev, type);
  lower(room, threadId);
  await sent.then(done, (e: unknown) => {
    if (!refused(e)) return;
    done();
    throw e;
  });
}
/** For a message this device doesn't have, as when a notification was answered right after a start. */
export async function sendReceiptFor(client: MatrixClient, w: Waiting): Promise<void> {
  const key = receiptsKey(client.getSafeUserId());
  write(key, [...read(key).filter((x) => !same(x, w)), w]);
  if (await post(client, w)) write(key, read(key).filter((x) => !(same(x, w) && x.eventId === w.eventId)));
}
/** True once there is nothing left to do about it. */
const post = (client: MatrixClient, w: Waiting) =>
  client.http.authedRequest(Method.Post, `/rooms/${encodeURIComponent(w.roomId)}/receipt/${encodeURIComponent(w.type)}/${encodeURIComponent(w.eventId)}`, undefined, { thread_id: w.threadId }).then(() => true, refused);
function lower(room: Room, threadId: string): void {
  const thread = threadId === "main" ? undefined : threadId;
  const left = unreadAfter(room, thread);
  for (const type of [NotificationCountType.Total, NotificationCountType.Highlight]) {
    const now = thread ? room.getThreadUnreadNotificationCount(thread, type) : room.getRoomUnreadNotificationCount(type);
    if (thread && left === 0) room.setThreadUnreadNotificationCount(thread, type, 0);
    else if (now > left) thread ? room.setThreadUnreadNotificationCount(thread, type, left) : room.setUnreadNotificationCount(type, left);
  }
}

/** Sends the ones that are left as soon as the server answers again. */
export function watchReceipts(client: MatrixClient): () => void {
  const key = receiptsKey(client.getSafeUserId());
  let busy = false;
  const goOn = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const w of read(key)) {
        if (!(await post(client, w))) return;
        write(key, read(key).filter((x) => !(same(x, w) && x.eventId === w.eventId)));
      }
    } finally {
      busy = false;
    }
  };
  const onSync = (state: SyncState, _old: SyncState | null, data?: { fromCache?: boolean }) => {
    if (state === SyncState.Syncing && !data?.fromCache && read(key).length) void goOn();
  };
  client.on(ClientEvent.Sync, onSync);
  return () => void client.off(ClientEvent.Sync, onSync);
}
