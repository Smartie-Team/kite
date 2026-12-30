import { EventEmitter } from "node:events";
import { ClientEvent, NotificationCountType, ReceiptType, SyncState, MatrixEvent, type MatrixClient, type Room } from "matrix-js-sdk";
import { beforeEach, expect, it, vi } from "vitest";

const left = vi.hoisted(() => ({ n: 0 }));
const news = vi.hoisted(() => ({ here: true }));
vi.mock("@/matrix/client", () => ({ upToDate: () => news.here }));
vi.mock("@/matrix/rooms", () => ({ unreadAfter: () => left.n }));
import { receiptsKey, sendReceipt, watchReceipts } from "@/matrix/receipts";
import { answers } from "@/matrix/recover";

const KEY = receiptsKey("@me:hs");
/** A reply in a thread, unless it says it's something else. */
const ev = (id: string, rel: object = { rel_type: "m.thread", event_id: "$root" }) =>
  Object.assign(new MatrixEvent({ event_id: id, type: "m.room.message", content: { "m.relates_to": rel } }), { thread: { id: "$root" } });
let counts: Record<string, number>;
const room = {
  roomId: "!r",
  getThreadUnreadNotificationCount: (_: string, type: string) => counts[type],
  setThreadUnreadNotificationCount: (_: string, type: string, n: number) => (counts[type] = n),
} as unknown as Room;
const make = (send: () => Promise<unknown>, request = vi.fn(async () => ({}))) =>
  Object.assign(new EventEmitter(), { getSafeUserId: () => "@me:hs", sendReadReceipt: send, http: { authedRequest: request } }) as unknown as MatrixClient & { http: { authedRequest: typeof request } };
const offline = () => Promise.reject(Object.assign(new Error("fetch failed"), { name: "ConnectionError" }));

beforeEach(() => {
  localStorage.clear();
  counts = { [NotificationCountType.Total]: 5, [NotificationCountType.Highlight]: 1 };
  left.n = 0;
  news.here = true;
});

it("takes the number away at once, before the server has answered", () => {
  void sendReceipt(make(() => new Promise(() => undefined)), room, ev("$last"), ReceiptType.Read);
  expect(Object.values(counts)).toEqual([0, 0]);
});
it("leaves what comes after the message that was read", async () => {
  left.n = 2;
  await sendReceipt(make(async () => ({})), room, ev("$third"), ReceiptType.Read);
  expect(counts).toEqual({ total: 2, highlight: 1 });
  expect(localStorage.getItem(KEY)).toBeNull();
});
it("sends it later when there was no network, and only the newest of each thread", async () => {
  const client = make(offline);
  await sendReceipt(client, room, ev("$one"), ReceiptType.Read);
  await sendReceipt(client, room, ev("$two"), ReceiptType.ReadPrivate);
  const stop = watchReceipts(client);
  (client as unknown as EventEmitter).emit(ClientEvent.Sync, SyncState.Syncing, null, {});
  await vi.waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  expect(client.http.authedRequest.mock.calls).toEqual([["POST", "/rooms/!r/receipt/m.read.private/%24two", undefined, { thread_id: "$root" }]]);
  stop();
});
it("keeps a reaction to the message a thread starts with out of the thread", async () => {
  const client = make(offline);
  await sendReceipt(client, Object.assign(Object.create(room), { getRoomUnreadNotificationCount: () => 0 }) as Room, ev("$heart", { rel_type: "m.annotation", event_id: "$root", key: "x" }), ReceiptType.Read);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject([{ eventId: "$heart", threadId: "main" }]);
});
it("waits for the news before it tells the server, but shows it as read at once", async () => {
  news.here = false;
  const send = vi.fn(async () => ({}));
  const client = make(send);
  const echo = vi.fn();
  await sendReceipt(client, Object.assign(Object.create(room), { addLocalEchoReceipt: echo }) as Room, ev("$early"), ReceiptType.Read);
  expect(Object.values(counts)).toEqual([0, 0]);
  expect(echo).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  const stop = watchReceipts(client);
  (client as unknown as EventEmitter).emit(ClientEvent.Sync, SyncState.Syncing, null, {});
  await vi.waitFor(() => expect(client.http.authedRequest).toHaveBeenCalledOnce());
  stop();
});
it("gives up on what the server refuses", async () => {
  const no = Object.assign(new Error("no"), { httpStatus: 403 });
  await expect(sendReceipt(make(() => Promise.reject(no)), room, ev("$x"), ReceiptType.Read)).rejects.toBe(no);
  expect(localStorage.getItem(KEY)).toBeNull();
});
it("notices a database that is closed, and one that never answers", async () => {
  vi.useFakeTimers();
  const run = async (f: () => Promise<unknown>) => {
    const p = answers(f, (e) => /closed/.test(String(e)));
    await vi.advanceTimersByTimeAsync(9000);
    return p;
  };
  expect(await run(async () => 1)).toBe(true);
  expect(await run(() => Promise.reject(new Error("closed")))).toBe(false);
  expect(await run(() => Promise.reject(new Error("no such key")))).toBe(true);
  expect(await run(() => new Promise(() => undefined))).toBe(false);
  vi.useRealTimers();
});
