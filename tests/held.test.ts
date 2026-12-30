import { MatrixEvent, ReceiptType, type Room } from "matrix-js-sdk";
import { beforeEach, expect, it } from "vitest";
import { forgetHeld, heldKey, heldMentions, heldThreads, heldUnread, hold, release } from "@/matrix/held";

const ME = "@me:hs";
const ev = (id: string, ts: number, sender = "@them:hs", redacted = false) => {
  const relation = id === "$root" ? {} : { "m.relates_to": { rel_type: "m.thread", event_id: "$root" } };
  const e = new MatrixEvent({ event_id: id, room_id: "!r:hs", sender, origin_server_ts: ts, type: "m.room.message", content: { msgtype: "m.text", body: id, ...relation } });
  if (redacted) e.isRedacted = () => true;
  return e;
};
let events: MatrixEvent[];
let newest: MatrixEvent | undefined;
let receipt: { eventId: string; data: { ts: number } } | null;
let wholeChat: number;
let loaded: boolean;
let aside: { userId: string; eventId: string }[];
const thread = {
  id: "$root",
  get replyToEvent() { return newest ?? events.at(-1); },
  liveTimeline: { getEvents: () => events },
  getReadReceiptForUserId: (_: string, __: boolean, type: string) => (type === ReceiptType.Read ? receipt : null),
};
const room = {
  roomId: "!r:hs", myUserId: ME,
  getLiveTimeline: () => ({ getEvents: () => [ev("$root", 1), ev("$chat", 30)] }),
  getThread: () => (loaded ? thread : null),
  getReadReceiptForUserId: () => null, getLastUnthreadedReceiptFor: () => (wholeChat ? { ts: wholeChat } : undefined),
  get cachedThreadReadReceipts() { return new Map([["$root", aside]]); },
} as unknown as Room;
const left = (counted = 0) => heldUnread(room, "$root", counted);

beforeEach(() => {
  forgetHeld(ME);
  events = [ev("$root", 1), ev("$a", 10), ev("$b", 20), ev("$c", 30)];
  [newest, receipt, wholeChat, loaded, aside] = [undefined, { eventId: "$a", data: { ts: 12 } }, 0, true, []];
  hold(room, "$root", 2, 1);
});

it("keeps what the server forgot, and doesn't count it twice", () => {
  expect(left()).toBe(2);
  expect(heldMentions(room, "$root")).toBe(1);
  expect(left(2)).toBe(0);
  events.push(ev("$d", 40));
  expect(left(1)).toBe(2);
});
it("goes down with a receipt, an own reply and a deleted message", () => {
  receipt = { eventId: "$b", data: { ts: 35 } };
  expect(left()).toBe(1);
  receipt = { eventId: "$c", data: { ts: 35 } };
  expect(left()).toBe(0);
  expect(heldMentions(room, "$root")).toBe(0);
  receipt = { eventId: "$a", data: { ts: 12 } };
  events[3] = ev("$c", 30, "@them:hs", true);
  expect(left()).toBe(1);
  events.push(ev("$mine", 40, ME));
  expect(left()).toBe(0);
});
it("ends with a receipt for the whole chat, but not with an older one", () => {
  wholeChat = 15;
  expect(left()).toBe(2);
  wholeChat = 31;
  expect(left()).toBe(0);
});
it("ends with a receipt for the whole chat although the thread isn't loaded", () => {
  [loaded, aside, wholeChat] = [false, [{ userId: ME, eventId: "$a" }], 15];
  forgetHeld(ME);
  hold(room, "$root", 2, 1);
  expect(left()).toBe(2);
  // Another app had only got this far.
  wholeChat = 20;
  expect(left()).toBe(2);
  wholeChat = 31;
  expect(left()).toBe(0);
});
it("waits until enough is loaded to tell", () => {
  [events, newest] = [[ev("$root", 1)], ev("$c", 30)];
  expect(left()).toBe(2);
  receipt = { eventId: "$c", data: { ts: 35 } };
  expect(left()).toBe(0);
  loaded = false;
  aside = [{ userId: ME, eventId: "$a" }];
  expect(left()).toBe(2);
  aside.push({ userId: ME, eventId: "$c" });
  expect(left()).toBe(0);
});
it("is written down until it's let go", () => {
  expect(JSON.parse(localStorage.getItem(heldKey(ME))!)).toEqual({ "!r:hs": { $root: { n: 2, mentions: 1, receipt: "$a", newest: 30 } } });
  release(room);
  expect(heldThreads(room)).toEqual([]);
  expect(localStorage.getItem(heldKey(ME))).toBeNull();
});
