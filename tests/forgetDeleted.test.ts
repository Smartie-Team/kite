import { SyncAccumulator, type ISyncResponse } from "matrix-js-sdk";
import { expect, test } from "vitest";
import "../src/matrix/forgetDeleted";

const ROOM = "!r:x";
const message = (id: string, body: string, more: object = {}) => ({ event_id: id, type: "m.room.message", sender: "@ann:x", origin_server_ts: 1, content: { msgtype: "m.text", body }, unsigned: {}, ...more });
const deletion = (id: string, of: string, inContent = false) => ({ event_id: id, type: "m.room.redaction", sender: "@ann:x", origin_server_ts: 2, content: inContent ? { redacts: of } : {}, unsigned: {}, ...(inContent ? {} : { redacts: of }) });
const news = (next: string, events: object[], prev = "p") => ({ next_batch: next, rooms: { join: { [ROOM]: { timeline: { events, limited: false, prev_batch: prev }, state: { events: [] }, ephemeral: { events: [] }, account_data: { events: [] }, unread_notifications: {} } } } }) as unknown as ISyncResponse;
const kept = (acc: SyncAccumulator) => acc.getJSON(true).roomsData.join[ROOM]!.timeline;

for (const inContent of [false, true]) test(`the text of a deleted message isn't kept${inContent ? ", also in newer rooms" : ""}`, () => {
  const acc = new SyncAccumulator();
  acc.accumulate(news("1", [message("$a", "My secret bakery"), message("$b", "Stays")]));
  acc.accumulate(news("2", [deletion("$c", "$a", inContent)]));
  const { events, prev_batch } = kept(acc);
  expect(JSON.stringify(events)).not.toContain("secret");
  expect(JSON.stringify(events)).toContain("Stays");
  // It keeps its place, or the way to older messages would be lost with it.
  expect(events.map((e) => (e as { event_id: string }).event_id)).toEqual(["$a", "$b", "$c"]);
  expect(prev_batch).toBe("p");
  expect((events[0] as { unsigned: { redacted_because: object } }).unsigned.redacted_because).toMatchObject({ event_id: "$c" });
});

test("also not in what a message says about its thread", () => {
  const acc = new SyncAccumulator();
  const root = message("$root", "Who brings bread?", { unsigned: { "m.relations": { "m.thread": { count: 1, latest_event: message("$a", "My secret bakery") } } } });
  acc.accumulate(news("1", [root]));
  acc.accumulate(news("2", [deletion("$c", "$a")]));
  expect(JSON.stringify(kept(acc))).not.toContain("secret");
  expect(JSON.stringify(kept(acc))).toContain("bread");
});

test("what was kept by an earlier version is cleaned when it's read again", () => {
  const acc = new SyncAccumulator();
  acc.accumulate(news("1", [message("$a", "My secret bakery"), deletion("$c", "$a")]), true);
  expect(JSON.stringify(kept(acc))).not.toContain("secret");
});

test("state keeps what the rules of the chat need", () => {
  const acc = new SyncAccumulator();
  const member = { ...message("$m", ""), type: "m.room.member", state_key: "@ann:x", content: { membership: "join", displayname: "Ann" } };
  acc.accumulate(news("1", [member, deletion("$c", "$m")]));
  expect(JSON.stringify(kept(acc).events[0])).toContain("join");
});
