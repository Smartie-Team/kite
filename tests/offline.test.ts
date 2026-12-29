import { expect, it } from "vitest";
import type { IRoomEvent } from "matrix-js-sdk";
import { before, followed, hearNews, joined, type Stretch } from "@/matrix/offline";

const ev = (n: number, more = {}) => ({ event_id: `$${n}`, type: "m.room.message", origin_server_ts: n, content: {}, ...more }) as IRoomEvent;
const run = (from: number, to: number, token?: string | null): Stretch => ({ events: Array.from({ length: to - from + 1 }, (_, i) => ev(from + i)), token });
const ids = (s: Stretch) => s.events.map((e) => e.origin_server_ts);

it("goes on where it left off, and keeps no more than it should", () => {
  expect(joined(run(1, 10, "old"), run(8, 12, "new"))).toEqual(run(1, 12, "old"));
  expect(joined(undefined, run(8, 12, "new"))).toEqual(run(8, 12, "new"));
  expect(joined(run(8, 10, "old"), run(3, 12, "new"))).toEqual(run(3, 12, "new"));
  expect(ids(joined(run(1, 10, "old"), run(8, 12), 5))).toEqual([8, 9, 10, 11, 12]);
  expect(joined(run(1, 10, "old"), run(8, 12), 5).token).toBeUndefined();
  expect(joined(run(1, 10, "old"), { events: [] })).toEqual(run(1, 10, "old"));
});
it("never shows two parts as one when something between them is missing", () => {
  expect(joined(run(1, 10, "old"), run(20, 25, "new"))).toEqual(run(20, 25, "new"));
});
it("forgets what was deleted", () => {
  const now = { events: [ev(8), ev(9), ev(11, { type: "m.room.redaction", redacts: "$3" }), ev(12, { type: "m.room.redaction", content: { redacts: "$4" } })] };
  expect(ids(joined(run(1, 9), now))).toEqual([1, 2, 5, 6, 7, 8, 9, 11, 12]);
});
it("gives what came before a message, newest first", () => {
  expect(before(run(1, 10), "$5", 3)!.map((e) => e.event_id)).toEqual(["$4", "$3", "$2"]);
  expect(before(run(1, 10), "$5", 3, 4)!.map((e) => e.event_id)).toEqual(["$4"]);
  expect(before(run(1, 10), "$1", 3)).toBeNull();
  expect(before(run(1, 10), "$99", 3)).toBeNull();
  expect(before(undefined, "$1", 3)).toBeNull();
});
it("follows the server's news, and starts over where it left something out", () => {
  const start = followed(undefined, { events: run(5, 7).events, prev_batch: "a" })!;
  expect(start).toEqual({ events: run(5, 7).events, token: "a", from: "a", first: "$5" });
  const on = followed(start, { events: run(7, 9).events, prev_batch: "b" })!;
  expect(ids(on)).toEqual([5, 6, 7, 8, 9]);
  expect(on.from).toBe("a");
  expect(followed(on, { events: [] })).toBe(on);
  expect(followed(on, { events: run(20, 21).events, limited: true, prev_batch: "c" })).toEqual({ events: run(20, 21).events, token: "c", from: "c", first: "$20" });
});
it("keeps nothing of a message that was deleted since", () => {
  const start = followed(undefined, { events: [ev(5, { content: { body: "secret" } }), ev(6)], prev_batch: "a" })!;
  const on = followed(start, { events: [ev(7, { type: "m.room.redaction", redacts: "$5" })] })!;
  expect(ids(on)).toEqual([5, 6, 7]);
  expect(JSON.stringify(on)).not.toContain("secret");
});
it("puts up with a server that leaves out what's empty", async () => {
  // Tuwunel sends a chat without a timeline when only a receipt is new. An error here would stop all news.
  const got: unknown[] = [];
  const store = { getSavedSync: async () => null, setSyncData: async (d: unknown) => void got.push(d) };
  hearNews({ store } as never);
  const sync = { next_batch: "1", rooms: { join: { "!a:x": { ephemeral: {} } } } };
  await store.setSyncData(sync);
  expect(got).toEqual([sync]);
});
