import { MatrixEvent, type IPushRules, type MatrixClient } from "matrix-js-sdk";
import { PushProcessor } from "matrix-js-sdk/lib/pushprocessor";
import { expect, it } from "vitest";
import { levelsOf, rulesFor, type ThreadLevel } from "@/matrix/threadNotify";

const ME = "@me:test";
/** As a server answers: each new rule on top. The chat is muted, or it isn't. */
const rules = (level: ThreadLevel, muted: boolean): IPushRules => ({
  global: {
    override: rulesFor("$root", level, ME).map((r) => ({ rule_id: r.id, enabled: true, default: false, conditions: r.conditions, actions: r.actions })).reverse(),
    room: muted ? [{ rule_id: "!r:test", enabled: true, default: false, actions: [] }] : [],
    underride: [{ rule_id: ".m.rule.message", enabled: true, default: true, conditions: [], actions: ["notify"] }],
  },
}) as unknown as IPushRules;
const notifies = (level: ThreadLevel, muted: boolean, content: object) => {
  const client = { pushRules: rules(level, muted), getSafeUserId: () => ME, getUserId: () => ME, credentials: { userId: ME }, supportsIntentionalMentions: () => true, getRoom: () => null } as unknown as MatrixClient;
  const ev = new MatrixEvent({ event_id: "$x", room_id: "!r:test", sender: "@them:test", type: "m.room.message", content: { msgtype: "m.text", body: "Hi", ...content } });
  return new PushProcessor(client).actionsForEvent(ev).notify;
};
const reply = (to: string, more = {}) => ({ "m.relates_to": { rel_type: "m.thread", event_id: to }, ...more });
const hello = { "m.mentions": { user_ids: [ME] } };

it("a thread notifies as it was told to, and nothing else changes", () => {
  for (const muted of [true, false]) {
    expect(notifies("chat", muted, reply("$root"))).toBe(!muted);
    expect(notifies("all", muted, reply("$root"))).toBe(true);
    expect(notifies("none", muted, reply("$root", hello))).toBe(false);
    expect(notifies("mentions", muted, reply("$root"))).toBe(false);
    expect(notifies("mentions", muted, reply("$root", hello))).toBe(true);
    for (const level of ["all", "none", "mentions"] as const) {
      expect(notifies(level, muted, reply("$other"))).toBe(!muted);
      expect(notifies(level, muted, {})).toBe(!muted);
    }
  }
  // A reaction to the first message isn't a reply in its thread.
  expect(notifies("all", true, { "m.relates_to": { rel_type: "m.annotation", event_id: "$root" } })).toBe(false);
});
it("reads back what was set", () => {
  for (const level of ["all", "mentions", "none"] as const) expect(levelsOf(rules(level, false))).toEqual(new Map([["$root", level]]));
  expect(levelsOf(rules("chat", true)).size).toBe(0);
});
