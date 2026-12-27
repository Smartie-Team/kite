import { expect, it } from "vitest";
import type { IRoomEvent } from "matrix-js-sdk";
import { before, joined, type Stretch } from "@/matrix/offline";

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
