/**
 * What a single thread notifies about, whatever its chat does. It's kept as push rules on the server, so it holds for all
 * devices and for pushes while the app is closed. The rules look at the thread's id, which is readable in encrypted chats too.
 */
import { ConditionKind, PushRuleActionName, PushRuleKind, TweakName, type IPushRules, type MatrixClient } from "matrix-js-sdk";
import { getClient } from "./client";
import { bump } from "./hub";

/** `chat` is the same as the chat the thread is in. */
export type ThreadLevel = "chat" | "all" | "mentions" | "none";

export const THREAD_RULE = "app.kite.thread.";
/** Rule ids can't have slashes, which the ids of messages in very old rooms do. */
const nameOf = (threadId: string) => THREAD_RULE + threadId.replace(/[/\\]/g, "_");
const NOTIFY = [PushRuleActionName.Notify, { set_tweak: TweakName.Sound, value: "default" }];
const MENTION = [...NOTIFY, { set_tweak: TweakName.Highlight }];

interface Rule { id: string; conditions: object[]; actions: unknown[] }
/** The most important one last, as each new rule goes above those that are there. */
export function rulesFor(threadId: string, level: ThreadLevel, me: string): Rule[] {
  const inThread = [
    { kind: ConditionKind.EventPropertyIs, key: "content.m\\.relates_to.rel_type", value: "m.thread" },
    { kind: ConditionKind.EventPropertyIs, key: "content.m\\.relates_to.event_id", value: threadId },
  ];
  const id = nameOf(threadId);
  if (level === "chat") return [];
  const all = { id, conditions: inThread, actions: level === "all" ? NOTIFY : [] };
  if (level !== "mentions") return [all];
  return [
    all,
    { id: `${id}.room`, conditions: [...inThread, { kind: ConditionKind.EventPropertyIs, key: "content.m\\.mentions.room", value: true }, { kind: ConditionKind.SenderNotificationPermission, key: "room" }], actions: MENTION },
    { id: `${id}.me`, conditions: [...inThread, { kind: ConditionKind.EventPropertyContains, key: "content.m\\.mentions.user_ids", value: me }], actions: MENTION },
  ];
}

const read = new WeakMap<IPushRules, Map<string, ThreadLevel>>();
export function levelsOf(rules: IPushRules): Map<string, ThreadLevel> {
  let levels = read.get(rules);
  if (levels) return levels;
  read.set(rules, (levels = new Map()));
  const ours = (rules.global.override ?? []).filter((r) => r.enabled && r.rule_id.startsWith(THREAD_RULE));
  const ids = new Set(ours.map((r) => r.rule_id));
  for (const r of ours) {
    const threadId = r.conditions?.map((c) => c as { key?: string; value?: unknown }).find((c) => c.key === "content.m\\.relates_to.event_id")?.value;
    if (typeof threadId !== "string" || r.rule_id !== nameOf(threadId)) continue;
    levels.set(threadId, r.actions.includes(PushRuleActionName.Notify) ? "all" : ids.has(`${r.rule_id}.me`) ? "mentions" : "none");
  }
  return levels;
}
export const threadLevel = (client: MatrixClient, threadId: string): ThreadLevel => (client.pushRules && levelsOf(client.pushRules).get(threadId)) || "chat";
/** Its unread replies show in grey and don't count anywhere else. */
export const isQuiet = (level: ThreadLevel) => level === "mentions" || level === "none";

export async function setThreadLevel(roomId: string, threadId: string, level: ThreadLevel): Promise<void> {
  const client = getClient();
  const old = (await client.getPushRules()).global.override ?? [];
  const id = nameOf(threadId);
  const wanted = rulesFor(threadId, level, client.getSafeUserId());
  try {
    // An existing rule would keep its place, and these have to stand in the right order.
    for (const r of old) if ([id, `${id}.room`, `${id}.me`].includes(r.rule_id)) await client.deletePushRule("global", PushRuleKind.Override, r.rule_id);
    for (const r of wanted) await client.addPushRule("global", PushRuleKind.Override, r.id, { conditions: r.conditions, actions: r.actions } as never);
  } finally {
    client.setPushRules(await client.getPushRules());
    bump(roomId);
  }
}
