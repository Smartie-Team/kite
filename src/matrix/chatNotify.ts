/**
 * What a chat notifies about. Like in other Matrix apps these are push rules on the server, so they hold for all devices
 * and for pushes while the app is closed. A single thread can differ from its chat (`threadNotify.ts`).
 */
import { ConditionKind, Method, PushRuleActionName, PushRuleKind, RuleId, TweakName, type IPushRules, type MatrixClient, type Room } from "matrix-js-sdk";
import { THREAD_RULE } from "./threadNotify";

export type ChatLevel = "all" | "mentions" | "none";

const rings = (actions: unknown[]) => actions.includes(PushRuleActionName.Notify);
/** What was chosen for this one chat, here or in another app. */
export function chosenLevel(rules: IPushRules | undefined, roomId: string): ChatLevel | null {
  const own = (kind: PushRuleKind.Override | PushRuleKind.RoomSpecific) => rules?.global?.[kind]?.find((r) => r.enabled && r.rule_id === roomId);
  const over = own(PushRuleKind.Override);
  if (over && !rings(over.actions)) return "none";
  const room = own(PushRuleKind.RoomSpecific);
  return room ? (rings(room.actions) ? "all" : "mentions") : null;
}
/** Whether a chat without a choice of its own notifies about every message. Servers go by the number of people, not by what's a direct chat. */
function ringsByDefault(rules: IPushRules | undefined, room: Room): boolean {
  const [pair, more] = room.hasEncryptionStateEvent() ? [RuleId.EncryptedDM, RuleId.EncryptedMessage] : [RuleId.DM, RuleId.Message];
  const rule = (id: string) => rules?.global?.underride?.find((r) => r.enabled && r.rule_id === id);
  const first = room.getJoinedMemberCount() === 2 ? (rule(pair) ?? rule(more)) : rule(more);
  return !!first && rings(first.actions);
}
export const chatLevel = (client: MatrixClient, room: Room): ChatLevel =>
  chosenLevel(client.pushRules, room.roomId) ?? (ringsByDefault(client.pushRules, room) ? "all" : "mentions");

export async function setChatLevel(client: MatrixClient, room: Room, level: ChatLevel): Promise<void> {
  const { roomId } = room;
  const old = await client.getPushRules();
  const has = (kind: PushRuleKind.Override | PushRuleKind.RoomSpecific) => old.global[kind]?.some((r) => r.rule_id === roomId);
  const drop = async (kind: PushRuleKind.Override | PushRuleKind.RoomSpecific) => void (has(kind) && (await client.deletePushRule("global", kind, roomId)));
  try {
    if (level === "none") {
      // A new rule goes above the others. Those of threads have to stay above this one, or a thread couldn't be louder than its chat.
      const last = old.global.override?.findLast((r) => r.rule_id.startsWith(THREAD_RULE))?.rule_id;
      await drop(PushRuleKind.Override);
      await client.http.authedRequest(Method.Put, `/pushrules/global/override/${encodeURIComponent(roomId)}`, last ? { after: last } : undefined, {
        conditions: [{ kind: ConditionKind.EventMatch, key: "room_id", pattern: roomId }], actions: [],
      });
      return;
    }
    await drop(PushRuleKind.RoomSpecific);
    if (level === "mentions") await client.addPushRule("global", PushRuleKind.RoomSpecific, roomId, { actions: [] });
    // Without a rule it goes by the settings for all chats, so that's enough unless those are off.
    else if (!ringsByDefault(old, room)) await client.addPushRule("global", PushRuleKind.RoomSpecific, roomId, { actions: [PushRuleActionName.Notify, { set_tweak: TweakName.Sound, value: "default" }] } as never);
    await drop(PushRuleKind.Override);
  } finally {
    client.setPushRules(await client.getPushRules());
  }
}
