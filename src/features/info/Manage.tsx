import { EventType, GuestAccess, HistoryVisibility, JoinRule, Visibility, type MatrixEvent, type Room, type RoomMember } from "matrix-js-sdk";
import { useEffect, useState } from "react";
import { useClient } from "@/matrix/client";
import { memberName, serviceText } from "@/matrix/events";
import { useHistory } from "@/matrix/history";
import { CALL_MEMBER, chatKind, chatLink, spaceRule, spacesOf } from "@/matrix/rooms";
import { copyText, shareText } from "@/platform";
import { confirmDialog } from "@/ui/confirm";
import { useAsync } from "@/ui/hooks";
import { Avatar, Button, Dialog, Empty, Field, IconButton, PickRow, Row, SearchField, Section, Spinner, TextArea, ToggleRow } from "@/ui/kit";
import { Sheet, SheetPage } from "@/ui/Sheet";
import { attempt, closeModal, openMenu, openModal, toast, useUi } from "@/ui/store";
import { fullTime, lastSeen, plural } from "@/ui/time";
import { PeoplePicker, PhotoPicker } from "../compose/NewChat";
import { matches, type Person } from "../compose/people";
import { Page } from "./InfoPanel";
import { QrDialog } from "./Profile";

interface Props {
  room: Room;
  onBack: () => void;
}
const kindNoun = (room: Room) => ({ channel: "channel", space: "space", group: "group", dm: "chat", saved: "chat" })[chatKind(room)];
const content = (room: Room, type: string) => room.currentState.getStateEvents(type, "")?.getContent() ?? {};
const push = (page: Parameters<ReturnType<typeof useUi.getState>["pushInfo"]>[0]) => useUi.getState().pushInfo(page);

/* ---------- members ---------- */

// Comparing through one collator is many times faster than localeCompare, which matters with thousands of names.
const names = new Intl.Collator();
export function sortedMembers(room: Room): RoomMember[] {
  const online = (m: RoomMember) => (m.user?.currentlyActive || m.user?.presence === "online" ? 1 : 0);
  return room.getJoinedMembers().sort((a, b) => b.powerLevel - a.powerLevel || online(b) - online(a) || names.compare(a.name, b.name));
}
export const roleOf = (level: number) => (level > 100 ? "creator" : level === 100 ? "owner" : level >= 50 ? "admin" : level < 0 ? "restricted" : "");

export function MemberRow({ member: m, room, action }: { member: RoomMember; room: Room; action?: React.ReactNode }) {
  const u = m.user;
  const status = m.membership === "invite" ? "invited" : lastSeen(u?.presence, u?.lastActiveAgo ? u.lastActiveAgo + (Date.now() - u.lastPresenceTs) : undefined, u?.currentlyActive);
  return <Row leading={<Avatar id={m.userId} name={m.name} mxc={m.getMxcAvatarUrl()} size={42} online={status === "online"} />} title={m.userId === room.myUserId ? `${m.name} (you)` : m.name} subtitle={status} value={action ?? (roleOf(m.powerLevel) || undefined)} onClick={() => push({ type: "user", userId: m.userId, roomId: room.roomId })} />;
}

export function Members({ room, onBack }: Props) {
  const client = useClient();
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(100);
  useEffect(() => void room.loadMembersIfNeeded(), [room]);
  const list = sortedMembers(room).filter((m) => matches(q, m.name, m.userId));
  const invited = room.getMembersWithMembership("invite").filter((m) => matches(q, m.name, m.userId));
  return (
    <Page title={kindNoun(room) === "channel" ? "Subscribers" : "Members"} onBack={onBack} actions={room.canInvite(client.getSafeUserId()) && <IconButton icon="user-plus" label="Add people" onClick={() => push({ type: "invite", roomId: room.roomId })} />}>
      <div className="page-search"><SearchField value={q} onChange={setQ} placeholder="Search members" /></div>
      <Section>{list.slice(0, limit).map((m) => <MemberRow key={m.userId} member={m} room={room} />)}{list.length > limit && <Row accent title="Show more" onClick={() => setLimit(limit + 200)} />}{!list.length && <p className="muted center">Nobody found</p>}</Section>
      {invited.length > 0 && <Section title="Invited">{invited.map((m) => <MemberRow key={m.userId} member={m} room={room} />)}</Section>}
    </Page>
  );
}

/* ---------- invitations and requests ---------- */

export function InvitePage({ room, onBack }: Props) {
  const client = useClient();
  const link = chatLink(room);
  const knocks = room.getMembersWithMembership("knock");
  const invited = room.getMembersWithMembership("invite");
  const rule = room.getJoinRule();
  const canKick = room.currentState.hasSufficientPowerLevelFor("kick", room.getMember(room.myUserId)?.powerLevel ?? 0);
  return (
    <Page title="Invite people" onBack={onBack}>
      <Section>
        <Row icon="user-plus" accent title="Add people" onClick={() => openModal(<AddPeople room={room} />)} />
        <Row icon="share" accent title="Share link" onClick={() => attempt(async () => (await shareText(link)) === "copied" && toast("Link copied"))} />
        <Row icon="copy" accent title="Copy link" onClick={() => attempt(() => copyText(link), "Link copied")} />
        <Row icon="qr" accent title="QR code" onClick={() => openModal(<QrDialog title={room.name} link={link} />)} />
      </Section>
      <p className="section-footer">{rule === JoinRule.Public ? "Anyone with the link can join." : rule === JoinRule.Knock ? "People with the link can ask to join." : "The link opens this chat only for people you've added."}</p>
      {knocks.length > 0 && (
        <Section title="Requests to join">
          {knocks.map((m) => (
            <Row key={m.userId} leading={<Avatar id={m.userId} name={m.name} mxc={m.getMxcAvatarUrl()} size={42} />} title={m.name} subtitle={(m.events.member?.getContent().reason as string | undefined) ?? m.userId}
              value={<span className="row-buttons"><Button onClick={() => attempt(() => client.invite(room.roomId, m.userId))}>Accept</Button>{canKick && <IconButton icon="close" label="Decline" onClick={() => attempt(() => client.kick(room.roomId, m.userId))} />}</span>} />
          ))}
        </Section>
      )}
      {invited.length > 0 && (
        <Section title="Waiting for an answer">
          {invited.map((m) => <Row key={m.userId} leading={<Avatar id={m.userId} name={m.name} mxc={m.getMxcAvatarUrl()} size={42} />} title={m.name} subtitle={m.userId} value={canKick && <IconButton icon="close" label="Withdraw invitation" onClick={() => attempt(() => client.kick(room.roomId, m.userId), "Invitation withdrawn")} />} />)}
        </Section>
      )}
    </Page>
  );
}
function AddPeople({ room }: { room: Room }) {
  const client = useClient();
  const [picked, setPicked] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const exclude = [...room.getJoinedMembers(), ...room.getMembersWithMembership("invite")].map((m) => m.userId);
  const add = async () => {
    setBusy(true);
    const results = await Promise.allSettled(picked.map((p) => client.invite(room.roomId, p.userId)));
    const failed = picked.filter((_, i) => results[i]!.status === "rejected");
    setBusy(false);
    if (!failed.length) return closeModal();
    setPicked(failed);
    toast(`Couldn't invite ${failed.map((p) => p.name).join(", ")}`);
  };
  return <Sheet><SheetPage title="Add people" action={<Button busy={busy} disabled={!picked.length} onClick={() => void add()}>Add</Button>}><PeoplePicker picked={picked} onChange={setPicked} exclude={exclude} /></SheetPage></Sheet>;
}

/* ---------- edit ---------- */

const DAY = 86_400_000;
const TIMERS: [string, number][] = [["Off", 0], ["1 day", DAY], ["1 week", 7 * DAY], ["1 month", 30 * DAY], ["1 year", 365 * DAY]];
export function retentionOf(room: Room): number {
  const c = content(room, "m.room.retention");
  return Number(c.max_lifetime ?? content(room, "org.matrix.msc1763.retention").max_lifetime ?? 0);
}

export function EditChat({ room, onBack }: Props) {
  const client = useClient();
  const me = client.getSafeUserId();
  const may = (t: string) => room.currentState.maySendStateEvent(t, me);
  const kind = chatKind(room);
  const noun = kindNoun(room);
  const send = (type: string, c: object) => client.sendStateEvent(room.roomId, type as never, c as never, "");
  const name0 = (content(room, EventType.RoomName).name as string) ?? "";
  const topic0 = (content(room, EventType.RoomTopic).topic as string) ?? "";
  const [name, setName] = useState(name0);
  const [topic, setTopic] = useState(topic0);
  const dirty = name.trim() !== name0 || topic.trim() !== topic0;
  const save = () => attempt(async () => {
    if (name.trim() !== name0) await client.setRoomName(room.roomId, name.trim());
    if (topic.trim() !== topic0) await client.setRoomTopic(room.roomId, topic.trim());
    onBack();
  });
  const rule = room.getJoinRule();
  const spaces = spacesOf(room.roomId);
  const history = room.getHistoryVisibility();
  const timer = retentionOf(room);
  const encrypted = room.hasEncryptionStateEvent();
  const pick = (title: string, options: [string, () => Promise<unknown>, boolean][]) => (at: { x: number; y: number }) => openMenu(options.map(([label, run, checked]) => ({ label, checked, onSelect: () => attempt(run) })), at, <p className="menu-title">{title}</p>);
  const joinRule = (r: JoinRule) => () => send(EventType.RoomJoinRules, { join_rule: r });
  const level = room.getMember(me)?.powerLevel ?? 0;
  return (
    <Page title={`Edit ${noun}`} onBack={onBack} actions={dirty && <Button onClick={save} disabled={!name.trim()}>Save</Button>}>
      <div className="edit-head">
        {may(EventType.RoomAvatar) ? <PhotoPicker id={room.roomId} name={room.name} mxc={room.getMxcAvatarUrl()} size={104} onPick={(url) => send(EventType.RoomAvatar, { url })} /> : <Avatar id={room.roomId} name={room.name} mxc={room.getMxcAvatarUrl()} size={104} />}
        {may(EventType.RoomAvatar) && room.getMxcAvatarUrl() && <button type="button" className="link" onClick={() => attempt(() => send(EventType.RoomAvatar, {}))}>Remove photo</button>}
      </div>
      <div className="form-block">
        <Field label="Name" value={name} disabled={!may(EventType.RoomName)} onChange={(e) => setName(e.target.value)} maxLength={128} />
        {may(EventType.RoomTopic) && <TextArea label="Description" value={topic} onChange={setTopic} maxLength={2000} />}
      </div>
      {may(EventType.RoomJoinRules) && (
        <Section title="Access">
          <PickRow icon="lock" tile="#3a78e8" title="Who can join" value={rule === JoinRule.Public ? "Anyone" : rule === JoinRule.Knock ? "Anyone who asks" : rule === JoinRule.Restricted ? "Space members" : "Invited people"} onPick={pick("Who can join", [
            ["Invited people", joinRule(JoinRule.Invite), rule === JoinRule.Invite],
            ...(spaces.length ? [[spaces.length === 1 ? `Members of ${spaces[0]!.name}` : "Members of its spaces", () => send(EventType.RoomJoinRules, spaceRule(spaces.map((s) => s.roomId))), rule === JoinRule.Restricted] as [string, () => Promise<unknown>, boolean]] : []),
            ["Anyone who asks, after approval", joinRule(JoinRule.Knock), rule === JoinRule.Knock],
            ["Anyone", async () => (encrypted ? confirmPublic(() => joinRule(JoinRule.Public)()) : joinRule(JoinRule.Public)()), rule === JoinRule.Public],
          ])} />
          {rule === JoinRule.Public && <Row icon="link" tile="#34a853" title="Public link" value={room.getCanonicalAlias() ?? "None"} chevron onClick={() => openModal(<PublicLink room={room} />)} />}
          {may(EventType.RoomHistoryVisibility) && <PickRow icon="eye" tile="#af52de" title="History for new members" value={history === HistoryVisibility.Shared || history === HistoryVisibility.WorldReadable ? "Visible" : "Hidden"} onPick={pick("History for new members", [
            ["Visible", () => send(EventType.RoomHistoryVisibility, { history_visibility: HistoryVisibility.Shared }), history === HistoryVisibility.Shared],
            ["Hidden", () => send(EventType.RoomHistoryVisibility, { history_visibility: HistoryVisibility.Joined }), history === HistoryVisibility.Joined],
            ["Visible from when they're invited", () => send(EventType.RoomHistoryVisibility, { history_visibility: HistoryVisibility.Invited }), history === HistoryVisibility.Invited],
          ])} />}
        </Section>
      )}
      {kind !== "space" && may("m.room.retention") && (
        <Section title="Messages" footer="Servers that support retention delete old messages for everyone. Other servers may keep them.">
          <PickRow icon="timer" tile="#ff9500" title="Auto-delete" value={TIMERS.find(([, ms]) => ms === timer)?.[0] ?? plural(Math.round(timer / DAY), "day")} onPick={pick("Delete messages after", TIMERS.map(([label, ms]) => [label, () => send("m.room.retention", ms ? { max_lifetime: ms } : {}), ms === timer]))} />
          {!encrypted && may(EventType.RoomEncryption) && <Row icon="shield" tile="#34a853" title="Turn on encryption" onClick={() => confirmDialog({ title: "Turn on encryption?", text: "New messages will be readable only by people in this chat. You can't turn it off later, and bots or bridges may stop working.", confirm: "Turn on", onConfirm: () => send(EventType.RoomEncryption, { algorithm: "m.megolm.v1.aes-sha2" }) })} />}
        </Section>
      )}
      <Section title="People">
        <Row icon="key" tile="#8e8e93" title="Permissions" chevron onClick={() => push({ type: "permissions", roomId: room.roomId })} />
        <Row icon="star" tile="#ffcc00" title="Admins" value={room.getJoinedMembers().filter((m) => m.powerLevel >= 50).length} chevron onClick={() => push({ type: "admins", roomId: room.roomId })} />
        <Row icon="users" tile="#3a78e8" title={noun === "channel" ? "Subscribers" : "Members"} value={room.getJoinedMemberCount()} chevron onClick={() => push({ type: "members", roomId: room.roomId })} />
        <Row icon="close" tile="#ff3b30" title="Banned" value={room.getMembersWithMembership("ban").length} chevron onClick={() => push({ type: "banned", roomId: room.roomId })} />
        <Row icon="clock" tile="#5856d6" title="Recent actions" chevron onClick={() => push({ type: "log", roomId: room.roomId })} />
      </Section>
      {level >= 100 && <Section footer="Removes everyone, then leaves. Copies people already have stay with them."><Row icon="trash" danger title={`Close ${noun} for everyone`} onClick={() => confirmDialog({ title: `Close this ${noun}?`, text: `Everyone is removed from “${room.name}”. This can't be undone.`, confirm: "Remove everyone", danger: true, onConfirm: async () => {
        await send(EventType.RoomJoinRules, { join_rule: JoinRule.Invite });
        await client.setRoomDirectoryVisibility(room.roomId, Visibility.Private).catch(() => undefined);
        for (const m of [...room.getJoinedMembers(), ...room.getMembersWithMembership("invite")]) if (m.userId !== me && m.powerLevel < level) await client.kick(room.roomId, m.userId);
        await client.leave(room.roomId);
        await client.forget(room.roomId, true).catch(() => undefined);
        useUi.getState().openRoom(null);
      } })} /></Section>}
    </Page>
  );
}
function confirmPublic(run: () => Promise<unknown>): Promise<void> {
  confirmDialog({ title: "Make this chat public?", text: "It's encrypted, but anyone will be able to join and read new messages.", confirm: "Make public", onConfirm: run });
  return Promise.resolve();
}


function PublicLink({ room }: { room: Room }) {
  const client = useClient();
  const domain = client.getDomain()!;
  const current = room.getCanonicalAlias();
  const [local, setLocal] = useState(current?.endsWith(`:${domain}`) ? current.slice(1, current.lastIndexOf(`:${domain}`)) : "");
  const { data: listed, reload } = useAsync(async () => (await client.getRoomDirectoryVisibility(room.roomId)).visibility === Visibility.Public, [room]);
  const [busy, setBusy] = useState(false);
  const save = () => attempt(async () => {
    setBusy(true);
    try {
      const alias = local ? `#${local}:${domain}` : undefined;
      if (alias && alias !== current) await client.createAlias(alias, room.roomId);
      await client.sendStateEvent(room.roomId, EventType.RoomCanonicalAlias, { alias } as never, "");
      if (current && current !== alias && current.endsWith(`:${domain}`)) await client.deleteAlias(current).catch(() => undefined);
      closeModal();
    } finally {
      setBusy(false);
    }
  }, "Saved");
  return (
    <Dialog title="Public link" actions={<><Button variant="plain" onClick={closeModal}>Cancel</Button><Button busy={busy} onClick={save}>Save</Button></>}>
      <Field label="Link name" value={local} autoCapitalize="none" onChange={(e) => setLocal(e.target.value.toLowerCase().replace(/[^a-z0-9_.-]/g, ""))} hint={local ? `#${local}:${domain}` : "Leave empty to remove the link"} />
      <ToggleRow title="Show in public directory" subtitle={`People on ${domain} can find it by searching`} checked={!!listed} onChange={(v) => attempt(async () => (await client.setRoomDirectoryVisibility(room.roomId, v ? Visibility.Public : Visibility.Private), reload()))} />
    </Dialog>
  );
}

/* ---------- permissions ---------- */

type Levels = Record<string, any>;
interface Perm {
  title: string;
  get(l: Levels): number;
  set(l: Levels, v: number): void;
}
const stateLevel = (l: Levels, t: string) => l.events?.[t] ?? l.state_default ?? 50;
const PERMS: Perm[] = [
  { title: "Send messages", get: (l) => l.events_default ?? 0, set: (l, v) => (l.events_default = v) },
  { title: "React", get: (l) => l.events?.[EventType.Reaction] ?? l.events_default ?? 0, set: (l, v) => (l.events[EventType.Reaction] = v) },
  { title: "Add members", get: (l) => l.invite ?? 0, set: (l, v) => (l.invite = v) },
  { title: "Pin messages", get: (l) => stateLevel(l, EventType.RoomPinnedEvents), set: (l, v) => (l.events[EventType.RoomPinnedEvents] = v) },
  { title: "Change name, photo and description", get: (l) => stateLevel(l, EventType.RoomName), set: (l, v) => [EventType.RoomName, EventType.RoomTopic, EventType.RoomAvatar].forEach((t) => (l.events[t] = v)) },
  { title: "Start group calls", get: (l) => stateLevel(l, CALL_MEMBER), set: (l, v) => (l.events[CALL_MEMBER] = v) },
  { title: "Notify everyone with @room", get: (l) => l.notifications?.room ?? 50, set: (l, v) => (l.notifications = { ...l.notifications, room: v }) },
  { title: "Delete other people's messages", get: (l) => l.redact ?? 50, set: (l, v) => (l.redact = v) },
  { title: "Remove members", get: (l) => l.kick ?? 50, set: (l, v) => (l.kick = v) },
  { title: "Ban members", get: (l) => l.ban ?? 50, set: (l, v) => (l.ban = v) },
];
const who = (level: number) => (level <= 0 ? "Everyone" : level <= 50 ? "Admins" : "Owners");

export function Permissions({ room, onBack }: Props) {
  const client = useClient();
  const levels = content(room, EventType.RoomPowerLevels);
  const mine = room.getMember(client.getSafeUserId())?.powerLevel ?? 0;
  const may = room.currentState.maySendStateEvent(EventType.RoomPowerLevels, client.getSafeUserId());
  const guests = content(room, EventType.RoomGuestAccess).guest_access === GuestAccess.CanJoin;
  const change = (p: Perm, v: number) => attempt(async () => {
    const next: Levels = structuredClone(levels);
    next.events ??= {};
    p.set(next, v);
    await client.sendStateEvent(room.roomId, EventType.RoomPowerLevels, next as never, "");
  });
  return (
    <Page title="Permissions" onBack={onBack}>
      <Section footer={may ? undefined : "Only owners can change permissions."}>
        {PERMS.map((p) => {
          const v = p.get(levels);
          const row = { title: p.title, value: who(v) };
          return may && v <= mine ? <PickRow key={p.title} {...row} onPick={(at) => openMenu([0, 50, 100].filter((n) => n <= mine).map((n) => ({ label: who(n), checked: who(n) === who(v), onSelect: () => change(p, n) })), at)} /> : <Row key={p.title} {...row} />;
        })}
      </Section>
      {guests && <p className="section-footer">Guests without an account can join this chat.</p>}
    </Page>
  );
}

export function Admins({ room, onBack }: Props) {
  const list = sortedMembers(room).filter((m) => m.powerLevel >= 50);
  return (
    <Page title="Admins" onBack={onBack}>
      <Section footer="To add an admin, open a member's profile and switch on Admin.">{list.map((m) => <MemberRow key={m.userId} member={m} room={room} />)}<Row icon="user-plus" accent title="Choose a member" onClick={() => push({ type: "members", roomId: room.roomId })} /></Section>
    </Page>
  );
}
export function Banned({ room, onBack }: Props) {
  const client = useClient();
  useEffect(() => void room.loadMembersIfNeeded(), [room]);
  const list = room.getMembersWithMembership("ban");
  return (
    <Page title="Banned" onBack={onBack}>
      {list.length ? <Section>{list.map((m) => <Row key={m.userId} leading={<Avatar id={m.userId} name={m.name} size={42} />} title={m.name} subtitle={(m.events.member?.getContent().reason as string | undefined) ?? `Banned by ${memberName(room, m.events.member?.getSender())}`} value={<Button variant="tinted" onClick={() => attempt(() => client.unban(room.roomId, m.userId), "Unbanned")}>Unban</Button>} />)}</Section> : <Empty icon="ok" title="Nobody is banned" />}
    </Page>
  );
}

export function ActionLog({ room, onBack }: Props) {
  const text = (ev: MatrixEvent) => ev.getType() === EventType.RoomRedaction ? `${memberName(room, ev.getSender())} deleted a message`
    : ev.getType() === EventType.RoomPowerLevels ? `${memberName(room, ev.getSender())} changed permissions or admins`
    : ev.isState() ? serviceText(ev, room) : null;
  const { events, loading, done, loadMore } = useHistory(room, (ev) => !!text(ev), [], 40);
  return (
    <Page title="Recent actions" onBack={onBack}>
      {events.length > 0 && <Section>{events.map((ev) => <Row key={ev.getId()} leading={<Avatar id={ev.getSender()!} name={memberName(room, ev.getSender())} mxc={room.getMember(ev.getSender()!)?.getMxcAvatarUrl()} size={36} />} title={<span className="wrap">{text(ev)}</span>} subtitle={fullTime(ev.getTs())} />)}</Section>}
      <div className="center">{loading ? <Spinner size={22} /> : !done ? <Button variant="plain" onClick={loadMore}>Show older</Button> : !events.length && <p className="muted">Nothing recorded</p>}</div>
    </Page>
  );
}
