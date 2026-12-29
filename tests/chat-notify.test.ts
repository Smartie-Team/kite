import { MatrixEvent, type IPushRules, type MatrixClient, type Room } from "matrix-js-sdk";
import { PushProcessor } from "matrix-js-sdk/lib/pushprocessor";
import { expect, it } from "vitest";
import { chatLevel, setChatLevel, type ChatLevel } from "@/matrix/chatNotify";
import { rulesFor } from "@/matrix/threadNotify";

const ME = "@me:test";
const R = "!r:test";
type R1 = { rule_id: string; enabled: boolean; default: boolean; actions: unknown[]; conditions?: object[] };
/** A server that keeps rules in order: a new one on top, or right below the one it should come after. */
function server(groups = true) {
  const global: Record<string, R1[]> = {
    override: [{ rule_id: ".m.rule.is_user_mention", enabled: true, default: true, conditions: [{ kind: "event_property_contains", key: "content.m\\.mentions.user_ids", value: ME }], actions: ["notify", { set_tweak: "highlight" }] }],
    room: [],
    underride: [{ rule_id: ".m.rule.message", enabled: true, default: true, conditions: [{ kind: "event_match", key: "type", pattern: "m.room.message" }], actions: groups ? ["notify"] : [] }],
  };
  const put = (kind: string, id: string, body: object, after?: string) => {
    const list = global[kind]!;
    list.splice(after ? list.findIndex((r) => r.rule_id === after) + 1 : 0, 0, { rule_id: id, enabled: true, default: false, ...body } as R1);
  };
  const room = { roomId: R, hasEncryptionStateEvent: () => false, getJoinedMemberCount: () => 5 } as unknown as Room;
  const client = {
    pushRules: { global }, credentials: { userId: ME }, getUserId: () => ME, getSafeUserId: () => ME, supportsIntentionalMentions: () => true, getRoom: () => null,
    getPushRules: async () => structuredClone({ global }), setPushRules(r: IPushRules) { this.pushRules = r as never; },
    addPushRule: async (_: string, kind: string, id: string, body: object) => put(kind, id, body),
    deletePushRule: async (_: string, kind: string, id: string) => void (global[kind] = global[kind]!.filter((r) => r.rule_id !== id)),
    http: { authedRequest: async (_: string, path: string, query: { after?: string } | undefined, body: object) => put("override", decodeURIComponent(path.split("/").pop()!), body, query?.after) },
  };
  const asClient = client as unknown as MatrixClient;
  const notifies = (content: object) => new PushProcessor(asClient).actionsForEvent(new MatrixEvent({ event_id: "$x", room_id: R, sender: "@them:test", type: "m.room.message", content: { msgtype: "m.text", body: "Hi", ...content } })).notify;
  return { client: asClient, room, global, put, notifies, set: (l: ChatLevel) => setChatLevel(asClient, room, l), level: () => chatLevel(asClient, room) };
}
const hello = { "m.mentions": { user_ids: [ME] } };
const reply = { "m.relates_to": { rel_type: "m.thread", event_id: "$root" } };

it("a chat notifies as it was told to, whichever way it got there", async () => {
  for (const groups of [true, false]) {
    const s = server(groups);
    expect(s.level()).toBe(groups ? "all" : "mentions");
    const levels = ["all", "mentions", "none"] as const;
    for (const from of levels) for (const to of levels) {
      await s.set(from);
      await s.set(to);
      expect([from, to, s.level(), s.notifies({}), s.notifies(hello)]).toEqual([from, to, to, to === "all", to !== "none"]);
    }
  }
});
it("a thread that was told to notify still does in a chat that doesn't", async () => {
  const s = server();
  for (const r of rulesFor("$root", "all", ME)) s.put("override", r.id, { conditions: r.conditions, actions: r.actions });
  await s.set("none");
  expect([s.notifies(reply), s.notifies({}), s.notifies(hello)]).toEqual([true, false, false]);
});
it("reads a chat that another app muted", () => {
  const s = server();
  s.put("room", R, { actions: ["dont_notify"] });
  expect(s.level()).toBe("mentions");
  s.put("override", R, { conditions: [{ kind: "event_match", key: "room_id", pattern: R }], actions: ["dont_notify"] });
  expect(s.level()).toBe("none");
});
