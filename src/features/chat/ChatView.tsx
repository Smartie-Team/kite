import { tr, translate } from "@/i18n";
import { isQuiet, threadLevel } from "@/matrix/threadNotify";
import { canMove } from "@/matrix/move";
import { MoveDialog } from "../compose/MoveDialog";
import { EventStatus, EventType, RelationType, type MatrixEvent, type Room } from "matrix-js-sdk";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useClient, useClientStore, type Connection } from "@/matrix/client";
import { startCall } from "@/matrix/calls";
import { useRing } from "@/matrix/ring";
import { isMessageLike, memberName, plainBody, summarize, truncate } from "@/matrix/events";
import { useHistory } from "@/matrix/history";
import { useRoomTick } from "@/matrix/hub";
import { resend } from "@/matrix/unsent";
import { cancelScheduled, listScheduled, pinnedIds, sendScheduledNow, setPinnedMessage } from "@/matrix/messages";
import { canMarkDone, useThreadMarks } from "@/matrix/threadMarks";
import { replyCount } from "@/matrix/threads";
import { acceptInvite, chatLink, leaveChat, SPACE_NOTE, setMuted, setPinned, useChat, useChats, type Chat } from "@/matrix/rooms";
import { copyText, isTouch } from "@/platform";
import { useSettings } from "@/settings";
import { confirmDialog } from "@/ui/confirm";
import { useAsync, useEvent, useLayout } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { Avatar, Button, Dialog, IconButton, SearchField, Spinner } from "@/ui/kit";
import { attempt, closeModal, openMenu, openMenuFrom, openModal, toast, useUi, type MenuItem } from "@/ui/store";
import { fullTime, lastSeen, plural } from "@/ui/time";
import { openGroupCall, useGroupCallMembers } from "../calls/group";
import { confirmDelete } from "./actions";
import { watchEdges } from "./edges";
import { useLiveShares, stopLiveLocation } from "./beacon";
import { Composer, type ComposerHandle } from "./Composer";
import type { MessageContext } from "./Message";
import { followUpgrade } from "./enter";
import { openChat, openMessage } from "./navigate";
import { cycleRate, playAudio, stopAudio, usePlayer } from "./player";
import { levelItems } from "./levels";
import { threadItems, toggleDone } from "./threadActions";
import { Timeline, type TimelineHandle } from "./Timeline";

export function chatStatus(chat: Chat, room: Room, client: ReturnType<typeof useClient>): string {
  if (chat.typing.length) {
    if (chat.kind === "dm") return "typing…";
    const names = chat.typing.slice(0, 2).map((id) => memberName(room, id).split(" ")[0]);
    return chat.typing.length > 2 ? tr`${plural(chat.typing.length, "person", "people")} typing…` : names.length > 1 ? tr`${names[0]} and ${names[1]} are typing…` : tr`${names[0]} is typing…`;
  }
  if (chat.kind === "saved") return "";
  if (chat.kind === "dm" && chat.peerId) {
    const there = room.getMember(chat.peerId)?.membership;
    if (there === "invite") return "invited";
    if (there === "leave" || there === "ban") return tr`left the chat`;
    const u = client.getUser(chat.peerId);
    return lastSeen(u?.presence, u?.lastActiveAgo ? u.lastActiveAgo + (Date.now() - u.lastPresenceTs) : undefined, u?.currentlyActive);
  }
  return plural(chat.memberCount, chat.kind === "channel" ? "subscriber" : "member");
}

const REPLYABLE: string[] = [EventType.RoomMessage, EventType.Sticker, "org.matrix.msc3381.poll.start", "m.poll.start"];

export function ChatView({ roomId, threadId = null, eventId, onBack, embedded }: { roomId: string; threadId?: string | null; eventId?: string; onBack?: () => void; embedded?: boolean }) {
  const client = useClient();
  const room = client.getRoom(roomId);
  const chat = useChat(roomId);
  if (!room || !chat) return <div className="chat-empty"><Spinner /></div>;
  if (chat.membership !== "join") return <InviteView chat={chat} room={room} onBack={onBack} />;
  return <JoinedChat key={`${roomId}|${threadId}`} room={room} chat={chat} threadId={threadId} eventId={eventId} onBack={onBack} embedded={embedded} />;
}

function JoinedChat({ room, chat, threadId, eventId, onBack, embedded }: { room: Room; chat: Chat; threadId: string | null; eventId?: string; onBack?: () => void; embedded?: boolean }) {
  const client = useClient();
  const me = client.getSafeUserId();
  useRoomTick(room.roomId);
  const [replyTo, setReplyTo] = useState<MatrixEvent | null>(null);
  const [editing, setEditing] = useState<MatrixEvent | null>(null);
  const [searching, setSearching] = useState(false);
  const [dragging, setDragging] = useState(false);
  const edges = useCallback((el: HTMLDivElement) => watchEdges(el), []);
  const composer = useRef<ComposerHandle>(null);
  const timeline = useRef<TimelineHandle>(null);
  const focusEventId = useUi((s) => (threadId ? (eventId ?? null) : s.focusEventId));
  const focusNonce = useUi((s) => s.focusNonce);
  const selection = useUi((s) => (s.selection?.roomId === room.roomId ? s.selection.ids : null));
  const wallpaper = useSettings((s) => s.wallpaper);
  const pattern = useSettings((s) => s.wallpaperPattern);

  useEffect(() => void room.loadMembersIfNeeded().catch(() => undefined), [room]);

  const reply = useEvent((ev: MatrixEvent, quote?: string) => {
    if (ev.isSending()) return; // Nobody else knows it yet, so nothing can point at it.
    setEditing(null);
    setReplyTo(ev);
    if (quote) composer.current?.quote(quote);
    else composer.current?.focus();
  });
  const edit = useEvent((ev: MatrixEvent) => (setReplyTo(null), setEditing(ev)));
  const retry = useEvent((ev: MatrixEvent) => attempt(() => {
    const edit = ev.replacingEvent();
    return resend(client, room, edit && edit.status === EventStatus.NOT_SENT ? edit : ev);
  }));
  const ctx = useMemo<Omit<MessageContext, "jump">>(
    () => ({ room, me, isGroup: chat.kind === "group", isSaved: chat.kind === "saved", threadId, reply, edit, retry }),
    [room, me, chat.kind, threadId],
  );
  const editLast = () => {
    const last = [...room.getLiveTimeline().getEvents()].reverse().find((e) => e.getSender() === me && e.getType() === EventType.RoomMessage && !e.isRedacted() && (e.threadRootId ?? null) === threadId && e.getContent().msgtype === "m.text");
    if (last) setEditing(last);
  };
  const stepReply = (delta: -1 | 1) => {
    const list = room.getLiveTimeline().getEvents().filter((e) => REPLYABLE.includes(e.getType()) && !e.isRedacted() && !e.isRelation(RelationType.Replace) && !e.isSending() && (e.threadRootId === e.getId() ? null : (e.threadRootId ?? null)) === threadId);
    const at = replyTo ? list.findIndex((e) => e.getId() === replyTo.getId()) : list.length;
    const next = list[at + delta];
    if (next) {
      setReplyTo(next);
      timeline.current?.jump(next.getId()!);
    } else if (delta === 1) setReplyTo(null);
  };

  useEffect(() => {
    if (embedded) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearching(true);
      } else if (!isTouch && !e.defaultPrevented && e.key.length === 1 && e.key !== " " && !e.altKey && ((!e.metaKey && !e.ctrlKey) || e.key === "v")) {
        // Typing with nothing focused starts a message. The key itself lands in the field that gets the focus.
        const ui = useUi.getState();
        const busy = (e.target as Element).closest("input, textarea, select, [contenteditable]");
        if (!busy && !ui.menu && !ui.modal && !ui.viewer) composer.current?.focus();
      } else if (e.key === "Escape" && !e.defaultPrevented) {
        const ui = useUi.getState();
        if (ui.menu || ui.modal || ui.viewer) return;
        if (ui.selection) useUi.setState({ selection: null });
        else if (searching) setSearching(false);
        else if (ui.info.length) ui.popInfo();
        else ui.openRoom(null);
      }
    };
    window.addEventListener("keydown", onKey);
    const openSearch = () => setSearching(true);
    window.addEventListener("kite:search-chat", openSearch);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("kite:search-chat", openSearch);
    };
  }, [searching, embedded]);

  const tombstone = room.currentState.getStateEvents(EventType.RoomTombstone, "");
  const canSend = room.maySendMessage();
  const jump = (id: string) => timeline.current?.jump(id);
  const drag = {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: (e: React.DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      composer.current?.addFiles([...e.dataTransfer.files]);
    },
  };
  return (
    <div ref={edges} className="chat" data-wallpaper={wallpaper} data-pattern={pattern || undefined} {...(canSend ? drag : {})}>
      <div className="chat-top">
      {searching ? <SearchBar room={room} onClose={() => setSearching(false)} onJump={jump} />
        : threadId ? <ThreadHeader room={room} threadId={threadId} onBack={onBack} />
        : <ChatHeader room={room} chat={chat} onBack={onBack} onSearch={() => setSearching(true)} />}
      {!threadId && <GroupCallBanner room={room} />}
      {!threadId && <PinnedBar room={room} onJump={jump} />}
      <MiniPlayer />
      <LiveShareBar roomId={room.roomId} />
      </div>
      <Timeline ref={timeline} room={room} threadId={threadId} ctx={ctx} focusEventId={focusEventId} focusNonce={focusNonce} />
      <footer className="chat-footer">
        {selection ? <SelectionBar room={room} ids={selection} threadId={threadId} />
          : tombstone ? <div className="chat-notice"><span>{tr`This chat moved to a new room.`}</span><Button onClick={() => followUpgrade(room.roomId)}>{tr`Continue there`}</Button></div>
          : canSend ? <Composer ref={composer} room={room} threadId={threadId} replyTo={replyTo} editing={editing} clearContext={() => (setReplyTo(null), setEditing(null))} onSent={() => timeline.current?.toBottom()} editLast={editLast} stepReply={stepReply} showScheduled={threadId ? undefined : () => openModal(<ScheduledList room={room} />)} />
          : <div className="chat-notice"><Button variant="plain" onClick={() => attempt(() => setMuted(room.roomId, !chat.muted))}>{chat.muted ? tr`Unmute` : tr`Mute`}</Button></div>}
      </footer>
      {dragging && <div className="drop-zone"><Icon name="attach" size={40} /><b>{tr`Drop to send`}</b></div>}
    </div>
  );
}

/* ---------- headers ---------- */

/** What the header says instead while this may not be the newest there is. Who was typing back then doesn't matter any more. */
const BEHIND: Partial<Record<Connection, string>> = { offline: tr`waiting for network…`, connecting: "connecting…", updating: "updating…" };

function ChatHeader({ room, chat, onBack, onSearch }: { room: Room; chat: Chat; onBack?: () => void; onSearch: () => void }) {
  const client = useClient();
  const layout = useLayout();
  const connection = useClientStore((s) => s.connection);
  const ui = useUi.getState();
  const behind = BEHIND[connection];
  const typing = !behind && chat.typing.length > 0;
  const status = behind ?? chatStatus(chat, room, client);
  const active = typing || status === "online";
  const isDm = chat.kind === "dm";
  const inCall = useGroupCallMembers(room).length > 0;
  const callable = chat.kind === "dm" || chat.kind === "group";
  const call = (video: boolean) => (isDm ? attempt(() => startCall(room.roomId, video)) : openGroupCall(room.roomId, video));
  const menu = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    const items: MenuItem[] = [
      ...(layout === "compact" && callable ? [{ label: tr`Video call`, icon: "video", onSelect: () => call(true) }] : []),
      { label: tr`Search`, icon: "search", onSelect: onSearch },
      { label: tr`Threads`, icon: "threads", onSelect: () => ui.pushInfo({ type: "threads", roomId: room.roomId }) },
      ...(chat.kind === "group" || chat.kind === "channel"
        ? [{ label: tr`Notifications`, icon: chat.muted ? "mute" : "bell", onSelect: () => undefined, more: levelItems(chat) } satisfies MenuItem]
        : [{ label: chat.muted ? tr`Unmute` : tr`Mute`, icon: chat.muted ? "bell" : "mute", onSelect: () => attempt(() => setMuted(room.roomId, !chat.muted)) } satisfies MenuItem]),
      { label: chat.pinned ? tr`Unpin chat` : tr`Pin chat`, icon: chat.pinned ? "unpin" : "pin", onSelect: () => attempt(() => setPinned(room.roomId, !chat.pinned)) },
      ...(chat.kind === "saved" ? [] : [{ label: isDm ? tr`View profile` : tr`View info`, icon: "info", onSelect: () => ui.pushInfo({ type: "chat", roomId: room.roomId }) }]),
      ...(chat.kind === "saved" ? [] : [{ label: isDm ? tr`Delete chat` : chat.kind === "channel" ? tr`Leave channel` : tr`Leave group`, icon: "trash", danger: true, separator: true, onSelect: () => confirmLeave(chat) }]),
    ];
    if (isTouch) openMenuFrom(e.currentTarget, items);
    else openMenu(items, { x: r.right - 200, y: r.bottom + 4 });
  };
  return (
    <header className="chat-header" data-tauri-drag-region>
      {onBack && <BackButton onBack={onBack} roomId={room.roomId} />}
      <button type="button" className="chat-peer" onClick={() => (useUi.getState().info.length ? ui.closeInfo() : ui.pushInfo({ type: "chat", roomId: room.roomId }))}>
        <Avatar id={chat.peerId ?? room.roomId} name={chat.name} mxc={chat.avatarMxc} size={42} kind={chat.kind === "saved" ? "saved" : undefined} />
        <span>
          <b><span className="chat-name">{chat.name}</span>{chat.encrypted && <Icon name="lock" size={13} />}{chat.muted && <Icon name="mute" size={14} />}</b>
          {status && <small data-active={active || undefined}>{typing && <i className="typing-dots"><i /><i /><i /></i>}{status}</small>}
        </span>
      </button>
      <div className="page-actions">
        {layout !== "compact" && <IconButton icon="search" label={tr`Search in chat`} onClick={onSearch} />}
        {callable && !inCall && <IconButton icon="phone" label={isDm ? tr`Call` : tr`Start group call`} onClick={() => call(false)} />}
        {callable && !inCall && layout !== "compact" && <IconButton icon="video" label={tr`Video call`} onClick={() => call(true)} />}
        <IconButton icon="more" label={tr`More`} onClick={menu} />
      </div>
    </header>
  );
}

function BackButton({ onBack, roomId }: { onBack: () => void; roomId: string }) {
  const others = useUnreadElsewhere(roomId);
  return <button type="button" className="back-btn" aria-label={others ? tr`Back, ${others} unread chats` : tr`Back`} onClick={onBack}><Icon name="back" size={30} />{others > 0 && <span className="badge">{others}</span>}</button>;
}
function useUnreadElsewhere(roomId: string): number {
  return useChats((s) => {
    let n = 0;
    for (const c of s.chats.values()) if (c.roomId !== roomId && c.kind !== "space" && !c.muted && !c.archived && (c.unread || c.markedUnread)) n++;
    return n;
  });
}

function ThreadHeader({ room, threadId, onBack }: { room: Room; threadId: string; onBack?: () => void }) {
  const root = room.findEventById(threadId) ?? room.getThread(threadId)?.rootEvent;
  const thread = room.getThread(threadId);
  const n = thread ? replyCount(thread) : 0;
  const { name, done } = useThreadMarks(room, root);
  const behind = BEHIND[useClientStore((s) => s.connection)];
  const title = name || (root && truncate(summarize(root, room), 60)) || tr`Thread`;
  const about = [done && (done.by === room.myUserId ? tr`Done by you` : tr`Done by ${memberName(room, done.by)}`), room.name, n > 0 && plural(n, "reply", "replies")].filter(Boolean).join(" · ");
  const menu = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    const items: MenuItem[] = [
      ...threadItems(room, root!),
      { label: tr`Show in chat`, icon: "chat", onSelect: () => useUi.getState().openRoom(room.roomId, threadId) },
      { label: tr`Copy link`, icon: "link", onSelect: () => attempt(() => copyText(chatLink(room, threadId)), tr`Link copied`) },
    ];
    if (isTouch) openMenuFrom(e.currentTarget, items);
    else openMenu(items, { x: r.right - 200, y: r.bottom + 4 });
  };
  return (
    <header className="chat-header" data-tauri-drag-region>
      {onBack && <IconButton icon="back" label={tr`Back`} size={28} onClick={onBack} />}
      <button type="button" className="chat-peer" aria-label={tr`Show in chat`} onClick={() => useUi.getState().openRoom(room.roomId, threadId)}><span><b><span className="chat-name" dir="auto">{title}</span></b><small>{behind ?? about}</small></span></button>
      {isQuiet(threadLevel(room.client, threadId)) && <Icon name="mute" size={16} className="muted-icon" />}
      {root && n > 0 && <div className="page-actions">
        {canMarkDone(room) && <IconButton icon="ok" label={done ? tr`Open again` : tr`Mark as done`} aria-pressed={!!done} className="done-btn" onClick={() => toggleDone(room, root)} />}
        <IconButton icon="more" label={tr`Thread options`} onClick={menu} />
      </div>}
    </header>
  );
}

export function confirmLeave(chat: Chat): void {
  const noun = chat.kind === "dm" ? "chat" : chat.kind === "channel" ? "channel" : chat.kind === "space" ? "space" : "group";
  confirmDialog({
    title: chat.kind === "dm" ? tr`Delete chat` : translate(`Leave ${noun}`),
    text: chat.kind === "dm" ? tr`Leave the chat with ${chat.name} and remove it from your list? They keep their copy.` : chat.isPublic ? tr`Leave “${chat.name}”?` : tr`Leave “${chat.name}”? You'll need an invitation to come back.`,
    confirm: chat.kind === "dm" ? tr`Delete` : tr`Leave`,
    danger: true,
    onConfirm: async () => {
      await leaveChat(chat.roomId);
      if (useUi.getState().roomId === chat.roomId) useUi.getState().openRoom(null);
    },
  });
}

/* ---------- bars under the header ---------- */

function PinnedBar({ room, onJump }: { room: Room; onJump: (id: string) => void }) {
  const client = useClient();
  const ids = pinnedIds(room);
  const [index, setIndex] = useState(0);
  const at = Math.min(index, ids.length - 1);
  const id = ids[ids.length - 1 - at];
  const local = id ? room.findEventById(id) : undefined;
  const { data } = useAsync(async () => {
    if (!id || local) return null;
    const ev = client.getEventMapper({ decrypt: false })(await client.fetchRoomEvent(room.roomId, id));
    await client.decryptEventIfNeeded(ev);
    return ev;
  }, [id, !!local]);
  const ev = local ?? data ?? undefined;
  if (!id || (ev && ev.isRedacted())) return null;
  const canPin = room.currentState.maySendStateEvent(EventType.RoomPinnedEvents, client.getSafeUserId());
  return (
    <div className="pinned-bar">
      <button type="button" className="pinned-main" onClick={() => (onJump(id), setIndex((at + 1) % ids.length))}>
        <span className="pinned-track" aria-hidden>{ids.slice(-4).map((_, i, a) => <i key={i} data-on={i === a.length - 1 - (at % a.length) || undefined} />)}</span>
        <span><b>{tr`Pinned message`}{ids.length > 1 ? tr` ${ids.length - at} of ${ids.length}` : ""}</b><span>{ev ? truncate(summarize(ev, room), 90) : tr`Loading…`}</span></span>
      </button>
      {canPin && <IconButton icon="close" size={20} label={tr`Unpin`} onClick={() => confirmDialog({ title: tr`Unpin message?`, confirm: tr`Unpin`, onConfirm: () => setPinnedMessage(room, id, false) })} />}
    </div>
  );
}

function MiniPlayer() {
  const s = usePlayer();
  if (!s.event) return null;
  return (
    <div className="mini-player">
      <IconButton icon={s.playing ? "pause" : "play"} label={s.playing ? tr`Pause` : tr`Play`} onClick={() => void playAudio(s.event!)} />
      <span><b>{s.title}</b></span>
      <button type="button" className="rate" onClick={cycleRate} aria-label={tr`Speed ${s.rate}x`}>{s.rate}×</button>
      <IconButton icon="close" label={tr`Stop`} size={20} onClick={stopAudio} />
      <i style={{ width: `${(s.position / (s.duration || 1)) * 100}%` }} />
    </div>
  );
}
function LiveShareBar({ roomId }: { roomId: string }) {
  const share = useLiveShares((s) => s.shares.find((x) => x.roomId === roomId));
  if (!share) return null;
  return <div className="mini-player live"><Icon name="pinmap" size={20} /><span>{tr`You're sharing your live location`}</span><button type="button" className="link" onClick={() => attempt(() => stopLiveLocation(roomId), tr`Stopped sharing`)}>{tr`Stop`}</button></div>;
}
function GroupCallBanner({ room }: { room: Room }) {
  const members = useGroupCallMembers(room);
  const isDirect = useChat(room.roomId)?.kind === "dm";
  const ringing = useRing((s) => s.ring?.roomId === room.roomId);
  if (!members.length || ringing) return null;
  return (
    <div className="call-banner">
      <span className="stacked">{members.slice(0, 3).map((id) => <Avatar key={id} id={id} name={memberName(room, id)} mxc={room.getMember(id)?.getMxcAvatarUrl()} size={28} />)}</span>
      <span><b>{isDirect ? tr`Call` : tr`Group call`}</b><small>{plural(members.length, "participant")}</small></span>
      <Button onClick={() => (isDirect ? attempt(() => startCall(room.roomId, false)) : openGroupCall(room.roomId, false))}>{tr`Join`}</Button>
    </div>
  );
}

/* ---------- search in chat ---------- */

function SearchBar({ room, onClose, onJump }: { room: Room; onClose: () => void; onJump: (id: string) => void }) {
  const [q, setQ] = useState("");
  // By name, because older pages can still bring something newer from a thread.
  const [chosen, setChosen] = useState<string | null>(null);
  const needle = q.trim().toLowerCase();
  const { events, loading, done, scanned, loadMore } = useHistory(needle.length >= 2 ? room : null, (ev) => isMessageLike(ev) && !!needle && plainBody(ev.getContent()).toLowerCase().includes(needle), [needle], 20);
  const hits = needle.length >= 2 ? events : [];
  const at = Math.max(0, hits.findIndex((e) => e.getId() === chosen));
  const current = hits[at];
  const threadId = current?.threadRootId && current.threadRootId !== current.getId() ? current.threadRootId : null;
  useEffect(() => setChosen(null), [needle]);
  useEffect(() => {
    // Opening a thread would cover the search on a phone, so the chat shows what the thread is about.
    if (current) onJump(threadId ?? current.getId()!);
  }, [current?.getId()]);
  const step = (d: number) => {
    const next = at + d;
    if (next >= hits.length) loadMore();
    else if (next >= 0) setChosen(hits[next]!.getId()!);
  };
  return (
    <header className="chat-header search-header">
      <IconButton icon="back" label={tr`Close search`} size={28} onClick={onClose} />
      <SearchField value={q} onChange={setQ} autoFocus placeholder={tr`Search this chat`} onKeyDown={(e) => {
        if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
        if (e.key === "Escape") (e.stopPropagation(), e.preventDefault(), onClose());
      }} />
      <span className="search-count" role="status">{needle.length < 2 ? "" : hits.length ? tr`${at + 1} of ${hits.length}${done ? "" : "+"}` : loading ? tr`Searched ${scanned}…` : tr`No results`}</span>
      {threadId && <IconButton icon="threads" label={tr`Show in its thread`} onClick={() => void openMessage(room.roomId, current!.getId()!, threadId)} />}
      <IconButton icon="up" label={tr`Older result`} disabled={!hits.length || (at >= hits.length - 1 && done)} onClick={() => step(1)} />
      <IconButton icon="down" label={tr`Newer result`} disabled={at === 0} onClick={() => step(-1)} />
    </header>
  );
}

/* ---------- footer variants ---------- */

function SelectionBar({ room, ids, threadId }: { room: Room; ids: Set<string>; threadId: string | null }) {
  const client = useClient();
  const events = [...ids].map((id) => room.findEventById(id)).filter((e): e is MatrixEvent => !!e).sort((a, b) => a.getTs() - b.getTs());
  const clear = () => useUi.setState({ selection: null });
  const canDelete = events.every((e) => e.getSender() === client.getUserId() || room.currentState.maySendRedactionForEvent(e, client.getSafeUserId()));
  return (
    <div className="selection-bar">
      <IconButton icon="close" label={tr`Cancel selection`} onClick={clear} />
      <b>{tr`${ids.size} selected`}</b>
      <IconButton icon="copy" label={tr`Copy`} onClick={() => attempt(async () => {
        await copyText(events.map((e) => (events.length > 1 ? `${memberName(room, e.getSender())}: ${summarize(e, room)}` : summarize(e, room))).join("\n"));
        clear();
      }, tr`Copied`)} />
      <IconButton icon="move" label={tr`Move`} disabled={!canMove(room, events)} onClick={() => openModal(<MoveDialog room={room} events={events} fromThread={threadId} />)} />
      <IconButton icon="trash" label={tr`Delete`} disabled={!canDelete} onClick={() => confirmDelete(events, clear)} />
      <Button onClick={() => useUi.setState({ forwarding: events })}><Icon name="forward" size={18} />{tr`Forward`}</Button>
    </div>
  );
}

function ScheduledList({ room }: { room: Room }) {
  const { data, loading, error, reload } = useAsync(() => listScheduled(room.roomId), [room]);
  const act = (run: () => Promise<void>, done: string) => attempt(async () => (await run(), toast(done), reload()));
  return (
    <Dialog title={tr`Scheduled messages`} actions={<Button variant="plain" onClick={closeModal}>{tr`Done`}</Button>}>
      <div className="dialog-list">
        {loading && !data ? <Spinner /> : error ? <p className="error-text">{error.message}</p> : !data?.length ? <p className="muted center">{tr`Nothing scheduled. Write a message, then right-click or hold the send button.`}</p>
          : data.map((s) => (
            <div key={s.delayId} className="scheduled">
              <span><b>{fullTime(s.sendAt)}</b><span>{s.content.ciphertext ? tr`Encrypted message scheduled on another device` : truncate(plainBody(s.content), 120)}</span></span>
              <IconButton icon="send" size={20} label={tr`Send now`} onClick={() => act(() => sendScheduledNow(s.delayId), tr`Sent`)} />
              <IconButton icon="trash" size={20} label={tr`Cancel message`} onClick={() => act(() => cancelScheduled(s.delayId), tr`Cancelled`)} />
            </div>
          ))}
      </div>
    </Dialog>
  );
}

/* ---------- invitations ---------- */

function InviteView({ chat, room, onBack }: { chat: Chat; room: Room; onBack?: () => void }) {
  const client = useClient();
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const act = (kind: "accept" | "decline", run: () => Promise<unknown>) => attempt(async () => {
    setBusy(kind);
    try {
      await run();
    } finally {
      setBusy(null);
    }
  });
  const inviter = chat.inviter;
  const reason = room.getMember(client.getSafeUserId())?.events.member?.getContent().reason as string | undefined;
  return (
    <div className="chat invite" data-wallpaper={useSettings((s) => s.wallpaper)}>
      <header className="chat-header" data-tauri-drag-region>{onBack && <BackButton onBack={onBack} roomId={chat.roomId} />}<div className="chat-peer"><span><b>{chat.name}</b></span></div></header>
      <div className="invite-card">
        <Avatar id={chat.peerId ?? chat.roomId} name={chat.name} mxc={chat.avatarMxc} size={96} />
        <h2>{chat.name}</h2>
        {chat.membership === "knock" ? <p>{tr`You asked to join. An admin needs to approve it.`}</p> : <p>{inviter ? tr`${memberName(room, inviter)} (${inviter}) invited you` : tr`You've been invited`}</p>}
        {chat.kind === "space" && <p>{SPACE_NOTE}</p>}
        {reason && <blockquote>{reason}</blockquote>}
        <div className="invite-actions">
          {chat.membership === "invite" ? (
            <>
              <Button busy={busy === "accept"} disabled={!!busy} onClick={() => act("accept", async () => (await acceptInvite(chat.roomId), chat.kind === "space" && openChat(chat.roomId, { space: true })))}>{chat.kind === "dm" || room.getDMInviter() ? tr`Start chatting` : tr`Join`}</Button>
              <Button variant="plain" busy={busy === "decline"} disabled={!!busy} onClick={() => act("decline", async () => (await leaveChat(chat.roomId), useUi.getState().openRoom(null)))}>{tr`Decline`}</Button>
              {inviter && <Button variant="danger" disabled={!!busy} onClick={() => confirmDialog({ title: tr`Block and decline`, text: tr`${inviter} won't be able to invite you or message you again.`, confirm: tr`Block`, danger: true, onConfirm: async () => {
                await client.setIgnoredUsers([...client.getIgnoredUsers(), inviter]);
                await leaveChat(chat.roomId);
                useUi.getState().openRoom(null);
              } })}>{tr`Block`}</Button>}
            </>
          ) : <Button variant="plain" busy={busy === "decline"} onClick={() => act("decline", () => leaveChat(chat.roomId))}>{tr`Cancel request`}</Button>}
        </div>
      </div>
    </div>
  );
}
