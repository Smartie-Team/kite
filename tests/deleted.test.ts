import type { IRoomEvent } from "matrix-js-sdk";
import { expect, test } from "vitest";
import { joined } from "../src/matrix/offline";

const ev = (id: string, body: string, more: object = {}) => ({ event_id: id, type: "m.room.message", sender: "@ann:x", origin_server_ts: 1, content: { body }, unsigned: {}, ...more }) as unknown as IRoomEvent;
const about = (id: string, body: string) => ({ unsigned: { age: 1, "m.relations": { "m.thread": { count: 1, latest_event: ev(id, body) }, "m.reference": { chunk: [] } } } });
const gone = ev("$x", "", { type: "m.room.redaction", redacts: "$reply", content: {} });

test("the first message of a thread forgets a last reply that was deleted", () => {
  const old = { events: [ev("$root", "Who brings bread?", about("$reply", "My secret bakery")), ev("$reply", "My secret bakery"), ev("$b", "Stays")], token: "t" };
  const { events, token } = joined(old, { events: [ev("$b", "Stays"), gone] });
  expect(JSON.stringify(events)).not.toContain("secret");
  expect(events.map((e) => e.event_id)).toEqual(["$root", "$b", "$x"]);
  expect(events[0]!.content.body).toBe("Who brings bread?");
  expect(events[0]!.unsigned).toEqual({ age: 1, "m.relations": { "m.reference": { chunk: [] } } });
  expect(token).toBe("t");
});

test("one that wasn't deleted stays", () => {
  const root = ev("$root", "Who brings bread?", about("$other", "I do"));
  expect(joined({ events: [root, ev("$b", "Stays")] }, { events: [ev("$b", "Stays"), gone] }).events[0]).toEqual(root);
});
