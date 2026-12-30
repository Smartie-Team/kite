import { tr, translate } from "@/i18n";
import { enter } from "@/features/chat/enter";
import { EventType, type Room } from "matrix-js-sdk";
import QRCode from "qrcode";
import { useEffect, useRef } from "react";
import { getClient, useClient } from "@/matrix/client";
import { onDevicesChanged, startUserVerification } from "@/matrix/crypto";
import { useGlobalTick } from "@/matrix/hub";
import { startCall } from "@/matrix/calls";
import { userLink } from "@/matrix/links";
import { chatLink, findDm, openOrCreateDm, peerIdOf, setMuted, useChat, useChats, type Chat } from "@/matrix/rooms";
import { memberName } from "@/matrix/events";
import { useMedia } from "@/matrix/media";
import { copyText, shareText } from "@/platform";
import { confirmDialog, promptDialog } from "@/ui/confirm";
import { useAsync } from "@/ui/hooks";
import { Icon, type IconName } from "@/ui/Icon";
import { Avatar, Button, Dialog, IconButton, PickRow, Row, Section, ToggleRow } from "@/ui/kit";
import { anchorOf, attempt, closeModal, openMenu, openModal, toast, useUi, type MenuItem } from "@/ui/store";
import { lastSeen, plural } from "@/ui/time";
import { openGroupCall } from "../calls/group";
import { chatStatus, confirmLeave } from "../chat/ChatView";
import { RichText } from "../chat/content";
import { levelItems, LEVELS } from "../chat/levels";
import { renderBody } from "@/matrix/format";
import { Page } from "./InfoPanel";
import { MemberRow, sortedMembers } from "./Manage";
import { SharedMedia } from "./SharedMedia";
import { SpaceRooms } from "./SpaceRooms";

/* ---------- shared pieces ---------- */

function Hero({ id, name, mxc, kind, status, badge }: { id: string; name: string; mxc?: string | null; kind?: "saved"; status?: string; badge?: React.ReactNode }) {
  return (
    <div className="hero">
      <button type="button" className="hero-photo" disabled={!mxc} aria-label={tr`View photo`} onClick={() => openModal(<PhotoDialog mxc={mxc!} name={name} />)}><Avatar id={id} name={name} mxc={mxc} size={112} kind={kind} /></button>
      <h2>{name}{badge}</h2>
      {status && <p data-active={status === "online" || undefined}>{status}</p>}
    </div>
  );
}
function PhotoDialog({ mxc, name }: { mxc: string; name: string }) {
  const media = useMedia({ mxc });
  return <Dialog><button type="button" className="photo-dialog" aria-label={tr`Close`} onClick={closeModal}>{media.url && <img src={media.url} alt={name} />}</button></Dialog>;
}
export function ActionBar({ items }: { items: { icon: IconName; label: string; onClick: (e: React.MouseEvent) => void; hidden?: boolean }[] }) {
  return <div className="action-bar">{items.filter((i) => !i.hidden).map((i) => <button key={i.label} type="button" onClick={i.onClick}><Icon name={i.icon} size={24} />{i.label}</button>)}</div>;
}
const copyRow = (text: string, what: string) => () => attempt(() => copyText(text), tr`${what} copied`);

export function QrDialog({ link, title }: { link: string; title: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => void QRCode.toCanvas(ref.current!, link, { width: 240, margin: 2 }), [link]);
  return (
    <Dialog title={title} actions={<><Button variant="plain" onClick={closeModal}>{tr`Done`}</Button><Button onClick={() => attempt(async () => (await shareText(link)) === "copied" && toast(tr`Link copied`))}>{tr`Share`}</Button></>}>
      <canvas ref={ref} className="qr" aria-label={tr`QR code for ${link}`} />
      <p className="muted center break">{link}</p>
    </Dialog>
  );
}

const muteItems = (roomId: string, chat: Chat) => ({ icon: (chat.muted ? "bell" : "mute") as IconName, label: chat.muted ? tr`Unmute` : tr`Mute`, onClick: () => attempt(() => setMuted(roomId, !chat.muted)) });
const searchChat = (roomId: string) => {
  useUi.getState().openRoom(roomId);
  useUi.getState().closeInfo();
  setTimeout(() => window.dispatchEvent(new Event("kite:search-chat")), 50);
};

/* ---------- chat ---------- */

export function ChatInfo({ room, onBack, root }: { room: Room; onBack: () => void; root: boolean }) {
  const client = useClient();
  const chat = useChat(room.roomId);
  const push = useUi.getState().pushInfo;
  if (!chat) return null;
  const peer = chat.kind === "dm" ? peerIdOf(room) : null;
  if (peer) return <UserInfo userId={peer} dmRoom={room} onBack={onBack} root={root} />;

  const me = client.getSafeUserId();
  const topic = room.currentState.getStateEvents(EventType.RoomTopic, "")?.getContent().topic as string | undefined;
  const alias = room.getCanonicalAlias();
  const noun = chat.kind === "channel" ? "Channel" : chat.kind === "space" ? "Space" : "Group";
  const canEdit = [EventType.RoomName, EventType.RoomTopic, EventType.RoomAvatar, EventType.RoomPowerLevels, EventType.RoomJoinRules].some((t) => room.currentState.maySendStateEvent(t, me));
  const canInvite = room.canInvite(me);
  const knocks = room.getMembersWithMembership("knock").length;
  const saved = chat.kind === "saved";
  const members = sortedMembers(room);
  const more = (e: React.MouseEvent) => openMenu([
    { label: tr`Copy link`, icon: "link", onSelect: copyRow(chatLink(room), tr`Link`) },
    { label: tr`Report`, icon: "flag", onSelect: () => promptDialog({ title: translate(`Report ${noun.toLowerCase()}`), label: tr`What's wrong?`, text: tr`Your server's moderators will see this report.`, confirm: tr`Report`, onSubmit: async (reason) => (await client.reportRoom(room.roomId, reason), toast(tr`Report sent`)) }) },
    { label: translate(`Leave ${noun.toLowerCase()}`), icon: "logout", danger: true, separator: true, onSelect: () => confirmLeave(chat) },
  ], anchorOf(e));
  return (
    <Page title={saved ? tr`Saved Messages` : translate(`${noun} info`)} onBack={onBack} root={root} actions={canEdit && !saved && <Button variant="plain" onClick={() => push({ type: "edit", roomId: room.roomId })}>{tr`Edit`}</Button>}>
      <Hero id={room.roomId} name={chat.name} mxc={chat.avatarMxc} kind={saved ? "saved" : undefined} status={saved ? undefined : chatStatus(chat, room, client)} />
      {!saved && (
        <ActionBar items={[
          { icon: "phone", label: tr`Call`, onClick: () => openGroupCall(room.roomId, false), hidden: chat.kind !== "group" },
          { ...muteItems(room.roomId, chat), hidden: chat.kind === "space" },
          { icon: "search", label: tr`Search`, onClick: () => searchChat(room.roomId), hidden: chat.kind === "space" },
          { icon: "user-plus", label: tr`Add`, onClick: () => push({ type: "invite", roomId: room.roomId }), hidden: !canInvite },
          { icon: "more", label: tr`More`, onClick: more },
        ]} />
      )}
      {(topic || alias) && (
        <Section>
          {topic && <div className="about"><RichText html={renderBody({ body: topic }, (s) => s)} /><small>{tr`Description`}</small></div>}
          {alias && <Row title={<span className="accent-text">{alias}</span>} subtitle={tr`Public link`} onClick={copyRow(chatLink(room), tr`Link`)} value={<IconButton icon="qr" label={tr`Show QR code`} onClick={(e) => (e.stopPropagation(), openModal(<QrDialog title={chat.name} link={chatLink(room)} />))} />} />}
        </Section>
      )}
      {!saved && (
        <Section>
          {knocks > 0 && canInvite && <Row icon="user-plus" tile="#34a853" title={tr`Requests to join`} value={knocks} chevron onClick={() => push({ type: "invite", roomId: room.roomId })} />}
          {chat.kind !== "space" && <Row icon="threads" tile="#3a78e8" title={tr`Threads`} value={chat.threadUnread || undefined} chevron onClick={() => push({ type: "threads", roomId: room.roomId })} />}
          {(chat.kind === "group" || chat.kind === "channel") && <PickRow icon={chat.muted ? "mute" : "bell"} tile="#ff3b30" title={tr`Notifications`} value={LEVELS[chat.level]} onPick={(at) => openMenu(levelItems(chat), at)} />}
          <Row icon={chat.encrypted ? "lock" : "globe"} tile={chat.encrypted ? "#34a853" : "#8e8e93"} title={chat.encrypted ? tr`End-to-end encrypted` : tr`Not encrypted`} subtitle={chat.encrypted ? tr`Only people in this chat can read it` : tr`The servers taking part can read messages`} />
        </Section>
      )}
      {chat.kind === "space" ? <SpaceRooms room={room} /> : null}
      {!saved && (chat.kind !== "channel" || canEdit) && (
        <Section title={plural(chat.memberCount, chat.kind === "channel" ? "subscriber" : "member")}>
          {canInvite && <Row icon="user-plus" accent title={chat.kind === "channel" ? tr`Add subscribers` : tr`Add members`} onClick={() => push({ type: "invite", roomId: room.roomId })} />}
          {members.slice(0, 6).map((m) => <MemberRow key={m.userId} member={m} room={room} />)}
          {chat.memberCount > 6 && <Row accent title={tr`Show all`} chevron onClick={() => push({ type: "members", roomId: room.roomId })} />}
        </Section>
      )}
      {chat.kind !== "space" && <SharedMedia room={room} />}
    </Page>
  );
}

/* ---------- person ---------- */

export function UserInfo({ userId, roomId, dmRoom, onBack, root }: { userId: string; roomId?: string; dmRoom?: Room; onBack: () => void; root: boolean }) {
  const client = useClient();
  useGlobalTick();
  const chats = useChats((s) => s.chats);
  const push = useUi.getState().pushInfo;
  const user = client.getUser(userId);
  const isMe = userId === client.getUserId();
  const { data: profile } = useAsync(() => client.getProfileInfo(userId).catch(() => null), [userId]);
  const room = dmRoom ?? (roomId ? client.getRoom(roomId) : null);
  const member = room?.getMember(userId);
  const name = profile?.displayname || member?.rawDisplayName || user?.displayName || userId;
  const mxc = profile?.avatar_url ?? member?.getMxcAvatarUrl() ?? user?.avatarUrl;
  const dm = dmRoom ?? client.getRoom(findDm(client, userId) ?? undefined);
  const chat = dm ? chats.get(dm.roomId) : undefined;
  const blocked = client.isUserIgnored(userId);
  const { data: trust, reload } = useAsync(async () => client.getCrypto()?.getUserVerificationStatus(userId), [userId]);
  const { data: devices, reload: reloadDevices } = useAsync(async () => {
    const map = await client.getCrypto()?.getUserDeviceInfo([userId], true);
    return [...(map?.get(userId)?.values() ?? [])];
  }, [userId]);
  useEffect(() => onDevicesChanged(client, userId, () => (reload(), reloadDevices())), [userId]);
  const common = [...chats.values()].filter((c) => c.kind !== "dm" && c.kind !== "saved" && c.membership === "join" && client.getRoom(c.roomId)?.getMember(userId)?.membership === "join");
  const verified = !!trust?.isCrossSigningVerified();
  const changed = !!trust?.needsUserApproval;
  const timezone = (profile as { "m.tz"?: string } | null)?.["m.tz"];

  const message = () => enter(() => openOrCreateDm(userId));
  const call = (video: boolean) => enter(() => openOrCreateDm(userId), { label: tr`Calling…`, open: (id) => startCall(id, video) });
  const verify = () => enter(() => openOrCreateDm(userId), { label: tr`Asking them…`, open: (id) => startUserVerification(client, userId, id) });
  const block = () => confirmDialog({
    title: blocked ? tr`Unblock ${name}?` : tr`Block ${name}?`,
    text: blocked ? tr`You'll see their messages again.` : tr`Their messages will be hidden everywhere, and they can't invite you. They won't be told.`,
    confirm: blocked ? tr`Unblock` : tr`Block`, danger: !blocked,
    onConfirm: () => client.setIgnoredUsers(blocked ? client.getIgnoredUsers().filter((u) => u !== userId) : [...client.getIgnoredUsers(), userId]),
  });
  const more = (e: React.MouseEvent) => {
    const items: MenuItem[] = [
      { label: tr`Share contact`, icon: "share", onSelect: () => attempt(async () => (await shareText(userLink(userId))) === "copied" && toast(tr`Link copied`)) },
      { label: tr`QR code`, icon: "qr", onSelect: () => openModal(<QrDialog title={name} link={userLink(userId)} />) },
      { label: tr`Report`, icon: "flag", onSelect: () => promptDialog({ title: tr`Report ${name}`, label: tr`What's wrong?`, text: tr`Your server's moderators will see this report.`, confirm: tr`Report`, onSubmit: async (reason) => {
        await client.http.authedRequest("POST" as never, `/users/${encodeURIComponent(userId)}/report`, undefined, { reason }, { prefix: "/_matrix/client/v3" });
        toast(tr`Report sent`);
      } }) },
      { label: blocked ? tr`Unblock` : tr`Block`, icon: "close", danger: !blocked, separator: true, onSelect: block },
      ...(chat ? [{ label: tr`Delete chat`, icon: "trash", danger: true, onSelect: () => confirmLeave(chat) }] : []),
    ];
    openMenu(items, anchorOf(e));
  };
  return (
    <Page title={isMe ? tr`You` : tr`Contact info`} onBack={onBack} root={root}>
      <Hero id={userId} name={name} mxc={mxc} badge={verified && <Icon name="shield-ok" size={20} className="verified" />} status={isMe ? undefined : lastSeen(user?.presence, user?.lastActiveAgo ? user.lastActiveAgo + (Date.now() - user.lastPresenceTs) : undefined, user?.currentlyActive)} />
      {!isMe && (
        <ActionBar items={[
          { icon: "chat", label: tr`Message#write`, onClick: message, hidden: !!dmRoom },
          { icon: "phone", label: tr`Call`, onClick: () => call(false) },
          { icon: "video", label: tr`Video`, onClick: () => call(true) },
          ...(chat && dmRoom ? [muteItems(chat.roomId, chat), { icon: "search" as const, label: tr`Search`, onClick: () => searchChat(chat.roomId) }] : []),
          { icon: "more", label: tr`More`, onClick: more },
        ]} />
      )}
      {changed && <div className="notice warn"><p>{tr`${name}'s encryption identity changed. That happens when someone resets their encryption. If you didn't expect it, check with them another way.`}</p><Button variant="tinted" onClick={() => attempt(async () => (await client.getCrypto()!.pinCurrentUserIdentity(userId), reload()))}>{tr`OK, got it`}</Button></div>}
      <Section>
        <Row title={<span className="accent-text">{userId}</span>} subtitle={tr`Matrix address`} onClick={copyRow(userId, tr`Address`)} />
        {timezone && <Row title={localTime(timezone)} subtitle={tr`Their local time`} />}
      </Section>
      {!isMe && (
        <Section title={tr`Encryption`} footer={verified ? undefined : tr`Compare emoji in person or on a call to be sure nobody is listening in.`}>
          <Row icon={verified ? "shield-ok" : "shield"} tile={verified ? "#34a853" : "#8e8e93"} title={verified ? tr`Verified` : tr`Verify contact`} subtitle={devices ? plural(devices.length, "device") : undefined} chevron={!verified} onClick={verified ? undefined : verify} />
        </Section>
      )}
      {room && member && !isMe && !dmRoom && <MemberAdmin room={room} userId={userId} />}
      {common.length > 0 && <Section title={plural(common.length, "group in common", "groups in common")}>{common.map((c) => <Row key={c.roomId} leading={<Avatar id={c.roomId} name={c.name} mxc={c.avatarMxc} size={42} />} title={c.name} subtitle={plural(c.memberCount, "member")} onClick={() => (c.kind === "space" ? push({ type: "chat", roomId: c.roomId }) : useUi.getState().openRoom(c.roomId))} />)}</Section>}
      {dmRoom && <SharedMedia room={dmRoom} />}
    </Page>
  );
}
function localTime(tz: string): string {
  try {
    return new Date().toLocaleTimeString([], { timeZone: tz, hour: "numeric", minute: "2-digit", weekday: "short" });
  } catch {
    return tz;
  }
}

/** Moderation actions, shown only when your power level allows them. */
function MemberAdmin({ room, userId }: { room: Room; userId: string }) {
  const client = getClient();
  const me = room.getMember(client.getSafeUserId());
  const them = room.getMember(userId);
  if (!me || !them) return null;
  const st = room.currentState;
  const above = me.powerLevel > them.powerLevel;
  const canRole = st.maySendStateEvent(EventType.RoomPowerLevels, me.userId) && above;
  const canKick = above && st.hasSufficientPowerLevelFor("kick", me.powerLevel) && them.membership === "join";
  const canBan = above && st.hasSufficientPowerLevelFor("ban", me.powerLevel);
  if (!canRole && !canKick && !canBan) return null;
  const name = memberName(room, userId);
  const isAdmin = them.powerLevel >= 50;
  return (
    <Section title={tr`In ${room.name}`}>
      {canRole && <ToggleRow title={tr`Admin`} subtitle={tr`Can remove messages and members`} checked={isAdmin} onChange={(v) => attempt(() => client.setPowerLevel(room.roomId, userId, v ? 50 : undefined))} />}
      {canRole && isAdmin && me.powerLevel > 100 - 1 && them.powerLevel < 100 && <Row icon="star" title={tr`Make owner`} onClick={() => confirmDialog({ title: tr`Make ${name} an owner?`, text: tr`Owners have full control. You won't be able to take this back.`, confirm: tr`Make owner`, danger: true, onConfirm: () => client.setPowerLevel(room.roomId, userId, 100) })} />}
      {canKick && <Row icon="logout" danger title={tr`Remove from chat`} onClick={() => promptDialog({ title: tr`Remove ${name}?`, label: tr`Reason (optional)`, allowEmpty: true, confirm: tr`Remove`, onSubmit: async (r) => (await client.kick(room.roomId, userId, r || undefined), useUi.getState().popInfo()) })} />}
      {canBan && <Row icon="close" danger title={them.membership === "ban" ? tr`Unban` : tr`Ban`} onClick={() => them.membership === "ban" ? attempt(() => client.unban(room.roomId, userId)) : promptDialog({ title: tr`Ban ${name}?`, text: tr`They'll be removed and can't come back until someone unbans them.`, label: tr`Reason (optional)`, allowEmpty: true, confirm: tr`Ban`, onSubmit: async (r) => (await client.ban(room.roomId, userId, r || undefined), useUi.getState().popInfo()) })} />}
    </Section>
  );
}
