import { MatrixEvent, ReceiptType, type Room } from "matrix-js-sdk";
import { beforeEach, expect, it } from "vitest";
import { threadPlace, threadUnread } from "@/matrix/rooms";

const ME = "@me:hs";
const ev = (id: string, ts: number, sender = "@them:hs") =>
  new MatrixEvent({ event_id: id, room_id: "!r:hs", sender, origin_server_ts: ts, type: "m.room.message", content: { msgtype: "m.text", body: id, ...(id === "$root" ? {} : { "m.relates_to": { rel_type: "m.thread", event_id: "$root" } }) } });
let events: MatrixEvent[];
let receipt: { eventId: string; data: { ts: number } } | null;
let wholeChat: number;
let server: number;
let muted: boolean;
const thread = { id: "$root", get liveTimeline() { return { getEvents: () => events }; }, get replyToEvent() { return events.at(-1); }, getReadReceiptForUserId: (_: string, __: boolean, type: string) => (type === ReceiptType.Read ? receipt : null) };
const room = {
  roomId: "!r:hs", myUserId: ME,
  client: { get pushRules() { return { global: { room: muted ? [{ rule_id: "!r:hs", enabled: true, actions: [] }] : [] } }; } },
  getThread: () => thread, getThreads: () => [thread], findEventById: (id: string) => events.find((e) => e.getId() === id),
  getLastUnthreadedReceiptFor: () => (wholeChat ? { ts: wholeChat } : undefined),
  getEventReadUpTo: () => null, getReadReceiptForUserId: () => null, hasEncryptionStateEvent: () => false,
  getThreadUnreadNotificationCount: () => server,
} as unknown as Room;
const place = (whole = false) => threadPlace(room, "$root", events, whole);

beforeEach(() => {
  events = [ev("$root", 1), ev("$a", 10), ev("$b", 20), ev("$c", 30), ev("$d", 40)];
  [receipt, wholeChat, server, muted] = [{ eventId: "$b", data: { ts: 25 } }, 0, 0, false];
});

it("goes by the receipt, whatever the server counts", () => {
  for (server of [0, 2, 9]) {
    expect(place()).toBe("$b");
    expect(threadUnread(room, "$root")).toBe(2);
  }
  receipt = { eventId: "$d", data: { ts: 45 } };
  expect(place()).toBeNull();
  expect(threadUnread(room, "$root")).toBe(0);
});
it("takes own replies and a receipt for the whole chat as read", () => {
  events.splice(4, 0, ev("$mine", 35, ME));
  expect(place()).toBe("$mine");
  wholeChat = 41;
  expect(place()).toBeNull();
});
it("asks for more when the receipt is further up, also if all of this is older than the receipt", () => {
  receipt = { eventId: "$far", data: { ts: 50 } };
  expect(place()).toBeUndefined();
  receipt = { eventId: "$far", data: { ts: 5 } };
  expect(place()).toBeUndefined();
  // There's nothing further up, so the message it was on is gone.
  receipt = { eventId: "$gone", data: { ts: 30 } };
  expect(place(true)).toBe("$c");
});
it("needs the server's count only for a thread nobody has a receipt for", () => {
  receipt = null;
  expect(place()).toBeNull();
  server = 3;
  expect(place()).toBe("$a");
  server = 9;
  expect(place()).toBeUndefined();
});
it("counts nothing in muted chats, but still knows the place", () => {
  muted = true;
  expect(threadUnread(room, "$root")).toBe(0);
  expect(place()).toBe("$b");
});
