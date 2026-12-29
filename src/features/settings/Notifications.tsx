import { PushRuleActionName, PushRuleKind, RuleId, TweakName } from "matrix-js-sdk";
import { useEffect, useState } from "react";
import { PUSH_GATEWAY_URL } from "@/config";
import { useClient } from "@/matrix/client";
import { useGlobalTick } from "@/matrix/hub";
import { LEVELS } from "@/features/chat/levels";
import { checkPush, type PushCheck } from "@/matrix/push";
import { setMuted, useChats } from "@/matrix/rooms";
import { notifications, platform } from "@/platform";
import { setSettings, useSettings } from "@/settings";
import { promptDialog } from "@/ui/confirm";
import { Avatar, Button, IconButton, Row, Section, ToggleRow } from "@/ui/kit";
import { attempt, errorText } from "@/ui/store";

export function Notifications() {
  const client = useClient();
  useGlobalTick();
  const s = useSettings();
  const chats = useChats((x) => x.chats);
  const [permission, setPermission] = useState<string | null>(null);
  const [, refresh] = useState(0);
  const [check, setCheck] = useState<PushCheck | "running" | null>(null);
  const runCheck = () => {
    setCheck("running");
    void checkPush(client).then(setCheck, (e: unknown) => setCheck({ ok: false, text: errorText(e) }));
  };
  useEffect(() => void notifications.permission().then(setPermission), []);
  const rules = client.pushRules?.global;
  const find = (kind: "underride" | "override", id: string) => rules?.[kind]?.find((r) => r.rule_id === id);
  const on = (id: string) => {
    const r = find("underride", id);
    return !!r?.enabled && r.actions.includes(PushRuleActionName.Notify);
  };
  const apply = (run: () => Promise<unknown>) => attempt(async () => {
    await run();
    client.setPushRules(await client.getPushRules());
    refresh((n) => n + 1);
  });
  // Encrypted messages match separate rules, so each switch changes both.
  const toggle = (ids: string[], v: boolean, sound: boolean) => apply(() => Promise.all(ids.map(async (id) => {
    await client.setPushRuleActions("global", PushRuleKind.Underride, id, v ? [PushRuleActionName.Notify, ...(sound ? [{ set_tweak: TweakName.Sound, value: "default" } as never] : [])] : []);
    await client.setPushRuleEnabled("global", PushRuleKind.Underride, id, true);
  })));
  const DM = [RuleId.DM, RuleId.EncryptedDM];
  const GROUP = [RuleId.Message, RuleId.EncryptedMessage];
  const keywords = (rules?.content ?? []).filter((r) => !r.rule_id.startsWith("."));
  const muted = [...chats.values()].filter((c) => c.muted && c.kind !== "space");
  const mention = find("override", RuleId.IsUserMention);
  return (
    <>
      {permission === "default" && <div className="notice"><p>Your system hasn't allowed notifications yet.</p><Button onClick={() => void notifications.request().then(setPermission)}>Allow</Button></div>}
      {permission === "denied" && <div className="notice warn"><p>Notifications are blocked. Turn them on in your {platform === "web" ? "browser's site settings" : "system settings"}.</p></div>}
      <Section title="This device" footer={platform === "ios" && !PUSH_GATEWAY_URL ? "This build has no push gateway, so notifications arrive only while the app is running." : platform === "web" ? "Notifications arrive while the app is open in a tab or installed." : undefined}>
        <ToggleRow title="Show notifications" checked={s.notifyEnabled} onChange={(v) => setSettings({ notifyEnabled: v })} />
        <ToggleRow title="Message preview" subtitle="Show the sender and text" checked={s.notifyPreview} onChange={(v) => setSettings({ notifyPreview: v })} />
        <ToggleRow title="Sounds" checked={s.notifySound} onChange={(v) => setSettings({ notifySound: v })} />
        <ToggleRow title="Count muted chats in the badge" checked={s.badgeIncludeMuted} onChange={(v) => setSettings({ badgeIncludeMuted: v })} />
      </Section>
      {platform === "ios" && PUSH_GATEWAY_URL && <Section title="When Kite is closed" footer={check === "running" ? "Sending a test notification. This can take a few seconds." : check ? `${check.text}${check.detail ? ` (${check.detail})` : ""}` : "Sends a test notification to this iPhone and shows where it gets stuck, if it does."}>
        <Row icon="bell" accent title={check === "running" ? "Checking…" : "Check notifications"} onClick={() => check !== "running" && runCheck()} />
      </Section>}
      <Section title="Notify me about" footer="These apply to all your devices.">
        <ToggleRow title="Private chats" checked={DM.some(on)} onChange={(v) => toggle(DM, v, true)} />
        <ToggleRow title="Groups and channels" checked={GROUP.some(on)} onChange={(v) => toggle(GROUP, v, false)} />
        {mention && <ToggleRow title="Mentions and replies" subtitle="Even in chats that don't notify otherwise" checked={mention.enabled} onChange={(v) => apply(() => client.setPushRuleEnabled("global", PushRuleKind.Override, RuleId.IsUserMention, v))} />}
      </Section>
      <Section title="Keywords" footer="Get notified when someone writes one of these words.">
        {keywords.map((k) => <Row key={k.rule_id} icon="hash" title={k.pattern} value={<IconButton icon="close" label={`Remove ${k.pattern}`} onClick={() => apply(() => client.deletePushRule("global", PushRuleKind.ContentSpecific, k.rule_id))} />} />)}
        <Row icon="plus" accent title="Add a keyword" onClick={() => promptDialog({ title: "Add a keyword", label: "Word or phrase", confirm: "Add", onSubmit: async (pattern) => {
          await client.addPushRule("global", PushRuleKind.ContentSpecific, pattern.replace(/[/\\]/g, "_").replace(/^\./, "_"), { pattern, actions: [PushRuleActionName.Notify, { set_tweak: TweakName.Sound, value: "default" }, { set_tweak: TweakName.Highlight }] } as never);
          client.setPushRules(await client.getPushRules());
        } })} />
      </Section>
      {muted.length > 0 && <Section title="Muted chats">{muted.map((c) => <Row key={c.roomId} leading={<Avatar id={c.peerId ?? c.roomId} name={c.name} mxc={c.avatarMxc} size={40} />} title={c.name} subtitle={c.kind === "dm" ? undefined : LEVELS[c.level]} value={<Button variant="tinted" onClick={() => attempt(() => setMuted(c.roomId, false))}>Unmute</Button>} />)}</Section>}
    </>
  );
}
