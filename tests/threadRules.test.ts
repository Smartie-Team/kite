import { MatrixEvent, type Room } from "matrix-js-sdk";
import { describe, expect, it } from "vitest";
import { isMessageLike } from "@/matrix/events";
import { readMarks } from "@/matrix/threadRules";

const DRAFT = "moe.crafty.matrix.thread_name";
const STANDARD = "m.thread.name";
const DONE = "app.kite.thread_done";
let n = 0;
const mark = (type: string, sender: string, content: object, ts = ++n) =>
  new MatrixEvent({ type, event_id: `$${n++}`, sender, origin_server_ts: ts, room_id: "!r", content: { ...content, "m.relates_to": { rel_type: type, event_id: "$root" } } });
const levels = (own: object = {}) => ({ users: { "@mod:hs": 50 }, users_default: 0, ...own });
const room = (l: object = levels()) => ({ getMember: () => null, currentState: { getStateEvents: () => ({ getContent: () => l }) } }) as unknown as Room;
const read = (events: MatrixEvent[], r = room()) => readMarks(events, r, "@ann:hs");

describe("the name of a thread", () => {
  it("comes from whoever started it or a moderator, and from nobody else", () => {
    const events = [mark(DRAFT, "@ann:hs", { name: "Trip" }), mark(DRAFT, "@mod:hs", { name: "Trip to Lviv" }), mark(DRAFT, "@eve:hs", { name: "Spam" })];
    expect(read(events).name).toBe("Trip to Lviv");
    expect(read(events, room(levels({ [DRAFT]: 0 }))).name).toBe("Spam");
  });
  it("follows the server's order, not the clocks", () => expect(read([mark(DRAFT, "@ann:hs", { name: "Old" }, 9e12), mark(DRAFT, "@ann:hs", { name: "New" }, 5)]).name).toBe("New"));
  it("goes away with an empty one, and the older doesn't show through", () => expect(read([mark(DRAFT, "@ann:hs", { name: "Trip" }), mark(DRAFT, "@ann:hs", { name: "  " })]).name).toBe(""));
  it("takes today's type and the standard one, whichever is newer", () => {
    expect(read([mark(DRAFT, "@ann:hs", { name: "Before" }), mark(STANDARD, "@ann:hs", { name: "After" })]).name).toBe("After");
    expect(read([mark(STANDARD, "@ann:hs", { name: "First" }), mark(DRAFT, "@ann:hs", { name: "Second" })]).name).toBe("Second");
  });
  it("is cut to 100 characters and survives nonsense", () => {
    expect([...read([mark(DRAFT, "@ann:hs", { name: "🪁".repeat(300) })]).name]).toHaveLength(100);
    expect(read([mark(DRAFT, "@ann:hs", { name: { a: 1 } })]).name).toBe("");
  });
});

describe("done", () => {
  it("can be set and taken back by anyone who writes there, and says who it was", () => {
    const set = mark(DONE, "@eve:hs", { done: true });
    expect(read([set]).done).toEqual({ by: "@eve:hs", ts: set.getTs() });
    expect(read([set, mark(DONE, "@bob:hs", { done: false })]).done).toBeNull();
  });
  it("doesn't touch the name", () => expect(read([mark(DRAFT, "@ann:hs", { name: "Trip" }), mark(DONE, "@eve:hs", { done: true })])).toMatchObject({ name: "Trip", done: { by: "@eve:hs" } }));
});

it("never shows as a message, also when it can't be read", () => {
  const locked = new MatrixEvent({ type: "m.room.encrypted", event_id: "$x", sender: "@a:hs", room_id: "!r", origin_server_ts: 1, content: { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "…", "m.relates_to": { rel_type: DRAFT, event_id: "$root" } } });
  expect(isMessageLike(locked)).toBe(false);
});
