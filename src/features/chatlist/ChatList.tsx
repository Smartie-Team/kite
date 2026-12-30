import { tr } from "@/i18n";
import { SwipeRow, type SwipeAction } from "./SwipeRow";
import { away } from "@/ui/away";
import { Pager, TabMark } from "@/ui/Pager";
import { warmNow } from "@/matrix/warm";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useClient, useClientStore } from "@/matrix/client";
import { arrange, inFolder, listFolders, saveFolders, spaceMembers, spaceTab, tabOrder, type Folder } from "@/matrix/folders";
import { useGlobalTick } from "@/matrix/hub";
import { leaveChat, markRead, markUnread, reorderPinned, setArchived, setMuted, setPinned, useChats, type Chat } from "@/matrix/rooms";
import { isTouch, modKey, notifications, platform } from "@/platform";
import { draftKeyOf, useDrafts } from "@/drafts";
import { getSettings, setSettings, useSettings } from "@/settings";
import { confirmDialog } from "@/ui/confirm";
import { useContextTrigger } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { MentionBadge, Avatar, Button, CheckMark, Empty, IconButton, SearchField, ThreadBadge } from "@/ui/kit";
import { attempt, openMenu, openModal, useUi, type MenuItem } from "@/ui/store";
import { compactCount, listTime, plural } from "@/ui/time";
import { confirmLeave } from "../chat/ChatView";
import { CryptoBanner } from "../crypto/Recovery";
import { FolderDialog } from "../settings/Folders";
import { NewChatDialog } from "../compose/NewChat";
import { ChatPeek } from "./ChatPeek";
import { GlobalSearch } from "./GlobalSearch";

export const isUnread = (c: Chat) => c.unread > 0 || c.markedUnread;

interface FolderTab {
  id: string;
  title: string;
  test: (c: Chat) => boolean;
  folder?: Folder;
  spaceId?: string;
}

function useFolderTabs(): FolderTab[] {
  const client = useClient();
  const tick = useGlobalTick();
  const chats = useChats((s) => s.chats);
  return useMemo(() => {
    const folders = listFolders(client);
    const spaces = [...chats.values()].filter((c) => c.kind === "space" && c.membership === "join").sort((a, b) => a.name.localeCompare(b.name));
    return [
      { id: "all", title: tr`All`, test: (c: Chat) => !c.archived },
      ...arrange<FolderTab>([...folders.map((folder) => ({ id: folder.id, title: folder.emoji ? `${folder.emoji} ${folder.title}` : folder.title, folder, test: (c: Chat) => inFolder(folder, c) })),
      ...spaces.map((s) => {
        const members = spaceMembers(client, s.roomId);
        return { id: spaceTab(s.roomId), title: s.name, spaceId: s.roomId, test: (c: Chat) => members.has(c.roomId) };
      })], tabOrder(client)),
    ];
  }, [tick, chats]);
}

export function ChatList() {
  const { chats, order } = useChats();
  const connection = useClientStore((s) => s.connection);
  const folderId = useUi((s) => s.folderId);
  const tabs = useFolderTabs();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const picked = useUi((s) => s.pickedChats);
  const archive = folderId === "archive";
  const tab = tabs.find((t) => t.id === folderId) ?? tabs[0]!;

  useEffect(() => {
    const focus = () => (setSearching(true), input.current?.focus(), input.current?.select());
    window.addEventListener("kite:focus-search", focus);
    return () => window.removeEventListener("kite:focus-search", focus);
  }, []);

  useEffect(() => {
    if (!picked) return;
    // Runs before the open chat sees the key, which would close that chat.
    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      if (e.key !== "Escape" || ui.menu || ui.modal || ui.viewer) return;
      e.stopPropagation();
      useUi.setState({ pickedChats: null });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [!picked]);
  useEffect(() => () => useUi.setState({ pickedChats: null }), [folderId]);

  const { all, invites, archived } = useMemo(() => {
    const all = order.map((id) => chats.get(id)!);
    return { all, invites: [...chats.values()].filter((c) => c.kind === "space" && c.membership === "invite"), archived: all.filter((c) => c.archived) };
  }, [chats, order]);
  const strip = useRef<HTMLDivElement>(null);
  const title = connection === "online" ? tr`Chats` : connection === "offline" ? tr`Waiting for network` : connection === "updating" ? tr`Updating` : tr`Connecting`;
  const cancel = () => (setQuery(""), setSearching(false), input.current?.blur());

  return (
    <div className="pane chat-list-pane" data-still={(searching && !archive) || !!picked || undefined}>
      {archive ? (
        <header className="list-header" data-tauri-drag-region><IconButton icon="back" label={tr`Back to chats`} size={28} onClick={() => useUi.setState({ folderId: "all" })} /><h1>{tr`Archived chats`}</h1></header>
      ) : (
        <header className="list-header" data-tauri-drag-region data-searching={searching || undefined}>
          <h1 aria-live="polite"><span key={title} className="list-title">{title}{connection !== "online" && <span className="list-dots" aria-hidden><i>.</i><i>.</i><i>.</i></span>}</span></h1>
          <IconButton icon="compose" label={tr`New message (${modKey}N)`} onClick={compose} />
          <div className="list-search">
            <SearchField inputRef={input} value={query} onChange={setQuery} onFocus={() => setSearching(true)} placeholder={tr`Search`} onKeyDown={(e) => {
              if (e.key === "Escape") (e.stopPropagation(), cancel());
              if (e.key === "ArrowDown") (e.preventDefault(), document.querySelector<HTMLElement>(".global-search button.row, .global-search button.chat-row")?.focus());
            }} />
            {searching && <button type="button" className="link" onClick={cancel}>{tr`Cancel`}</button>}
          </div>
        </header>
      )}
      {!searching && !archive && tabs.length > 1 && <FolderTabs strip={strip} tabs={tabs} active={tab.id} all={all} />}
      {/* The archive lies next to all chats, so the same finger that goes back from a chat goes back from here. */}
      <div className="list-body">
        {/* The list stays under a search. Building it again afterwards took six frames, and it lost its place. */}
        <div className="list-under" {...away(searching && !archive)}>
          <Pager ids={archive ? ["all", "archive"] : tabs.map((t) => t.id)} current={archive ? "archive" : tab.id} onChange={(id) => useUi.setState({ folderId: id })} strip={strip} yields={!archive} keep
            page={(id) => id === "archive" ? <FolderPage tab={null} all={archived} /> : <FolderPage tab={tabs.find((t) => t.id === id) ?? tabs[0]!} all={all} invites={invites} archived={archived} onCompose={compose} />} />
        </div>
        {searching && !archive && <div className="search-cover"><GlobalSearch query={query} onDone={cancel} /></div>}
      </div>
      {picked && !(searching && !archive) && <PickedBar chats={all.filter((c) => picked.has(c.roomId))} />}
    </div>
  );
}

const compose = () => openModal(<NewChatDialog />);
const NO_CHATS: Chat[] = [];
/** The chats of one folder. Without a tab it's the archive. */
const FolderPage = memo(function FolderPage({ tab, all, invites = NO_CHATS, archived = NO_CHATS, onCompose }: { tab: FolderTab | null; all: Chat[]; invites?: Chat[]; archived?: Chat[]; onCompose?: () => void }) {
  const first = tab?.id === "all";
  const list = tab ? [...(first ? invites : []), ...all.filter(tab.test)] : all;
  const pinned = list.filter((c) => c.pinned && tab).map((c) => c.roomId);
  const pins = useMemo(() => pinned, [pinned.join()]);
  return (
    <div className="scroll chat-list" role="group" aria-label={tab?.title ?? tr`Archived chats`}>
      {first && <><CryptoBanner /><NotificationBanner /></>}
      {first && archived.length > 0 && <ArchiveRow chats={archived} />}
      {tab?.spaceId && <SpaceBar spaceId={tab.spaceId} />}
      {list.map((c) => <ChatRow key={c.roomId} chat={c} pins={c.pinned ? pins : NO_PINS} />)}
      {!list.length && (
        !tab ? <Empty icon="archive" title={tr`Nothing archived`} />
        : first ? <Empty icon="chats" title={tr`No chats yet`}>{tr`Say hello to someone.`}<br /><Button onClick={onCompose}>{tr`New message`}</Button></Empty>
        : <Empty icon="folder" title={tr`Nothing here`}>{tab.folder ? tr`No chats match this folder.` : tr`Join chats from this space to see them here.`}</Empty>
      )}
    </div>
  );
});

/** Acts on every ticked chat at once. */
function PickedBar({ chats }: { chats: Chat[] }) {
  const done = () => useUi.setState({ pickedChats: null });
  const each = (list: Chat[], run: (c: Chat) => Promise<unknown>) => attempt(async () => {
    // One at a time, because pins and mutes rewrite shared account data.
    for (const c of list) await run(c);
    done();
  });
  const unread = chats.some(isUnread);
  const loud = chats.some((c) => !c.muted);
  const inside = chats.some((c) => !c.archived);
  const leavable = chats.filter((c) => c.kind !== "saved");
  const none = !chats.length;
  return (
    <div className="selection-bar picked-bar" role="toolbar" aria-label={tr`Selected chats`}>
      <IconButton icon="close" label={tr`Cancel selection`} onClick={done} />
      <b>{tr`${chats.length} selected`}</b>
      <IconButton icon={unread ? "checks" : "chat"} label={unread ? tr`Mark as read` : tr`Mark as unread`} disabled={none} onClick={() => each(unread ? chats.filter(isUnread) : chats, (c) => (unread ? markRead(c.roomId, !getSettings().sendReadReceipts) : markUnread(c.roomId)))} />
      <IconButton icon={loud ? "mute" : "bell"} label={loud ? tr`Mute` : tr`Unmute`} disabled={none} onClick={() => each(chats.filter((c) => c.muted !== loud), (c) => setMuted(c.roomId, loud))} />
      <IconButton icon={inside ? "archive" : "unarchive"} label={inside ? tr`Archive` : tr`Unarchive`} disabled={none} onClick={() => each(chats.filter((c) => c.archived !== inside), (c) => setArchived(c.roomId, inside))} />
      <IconButton icon="trash" label={tr`Delete or leave`} disabled={!leavable.length} onClick={() => confirmDialog({
        title: tr`Leave ${plural(leavable.length, "chat")}?`, text: tr`They disappear from your list. You may need an invitation to come back to a group.`, confirm: tr`Leave`, danger: true,
        onConfirm: async () => {
          for (const c of leavable) {
            await leaveChat(c.roomId);
            if (useUi.getState().roomId === c.roomId) useUi.getState().openRoom(null);
          }
          done();
        },
      })} />
    </div>
  );
}

function FolderTabs({ strip: ref, tabs, active, all }: { strip: React.RefObject<HTMLDivElement | null>; tabs: FolderTab[]; active: string; all: Chat[] }) {
  return (
    <div className="folder-tabs" role="tablist" ref={ref} onWheel={(e) => ref.current && !e.deltaX && (ref.current.scrollLeft += e.deltaY)}>
      <TabMark />
      {tabs.map((t) => {
        const unread = all.filter((c) => t.test(c) && isUnread(c));
        const loud = unread.some((c) => !c.muted);
        return <FolderTabButton key={t.id} tab={t} selected={t.id === active} count={unread.length} loud={loud} />;
      })}
    </div>
  );
}
function FolderTabButton({ tab, selected, count, loud }: { tab: FolderTab; selected: boolean; count: number; loud: boolean }) {
  const client = useClient();
  const menu = useContextTrigger((at) => {
    const items: MenuItem[] = [];
    if (tab.folder) {
      items.push({ label: tr`Edit folder`, icon: "edit", onSelect: () => openModal(<FolderDialog folder={tab.folder!} />) });
      items.push({ label: tr`Delete folder`, icon: "trash", danger: true, onSelect: () => confirmDialog({ title: tr`Delete folder?`, text: tr`Your chats stay where they are.`, confirm: tr`Delete`, danger: true, onConfirm: async () => (await saveFolders(listFolders(client).filter((f) => f.id !== tab.id)), useUi.setState({ folderId: "all" })) }) });
    }
    if (tab.spaceId) items.push({ label: tr`Space info`, icon: "info", onSelect: () => useUi.getState().pushInfo({ type: "chat", roomId: tab.spaceId! }) });
    if (tab.id !== "all") items.push({ label: tr`Change order`, icon: "grip", onSelect: () => useUi.setState({ tab: "settings", settingsPage: "folders" }) });
    items.push({ label: tr`Mark all as read`, icon: "checks", onSelect: () => attempt(() => Promise.all([...useChats.getState().chats.values()].filter((c) => tab.test(c) && isUnread(c) && c.membership === "join").map((c) => markRead(c.roomId, !getSettings().sendReadReceipts)))) });
    openMenu(items, at);
  });
  return (
    <button type="button" role="tab" aria-selected={selected} onClick={() => useUi.setState({ folderId: tab.id })} {...menu}>
      {tab.spaceId && <Icon name="folder" size={15} />}{tab.title}{count > 0 && <span className="badge" data-muted={!loud || undefined}>{count}</span>}
    </button>
  );
}

function ArchiveRow({ chats }: { chats: Chat[] }) {
  const unread = chats.filter(isUnread).length;
  return (
    <button type="button" className="chat-row archive-row" onClick={() => useUi.setState({ folderId: "archive" })}>
      <Avatar id="archive" name="" kind="archive" />
      <span className="chat-row-main"><span className="chat-row-top"><b>{tr`Archived chats`}</b></span><span className="chat-row-bottom"><span className="preview">{chats.slice(0, 5).map((c) => c.name).join(", ")}</span>{unread > 0 && <span className="badge" data-muted>{unread}</span>}</span></span>
    </button>
  );
}

function SpaceBar({ spaceId }: { spaceId: string }) {
  const space = useChats((s) => s.chats.get(spaceId));
  if (!space) return null;
  return (
    <button type="button" className="banner plain" onClick={() => useUi.getState().pushInfo({ type: "chat", roomId: spaceId })}>
      <Avatar id={spaceId} name={space.name} mxc={space.avatarMxc} size={36} />
      <span><b>{space.name}</b><small>{tr`${plural(space.memberCount, "member")} · browse and manage`}</small></span><Icon name="right" size={18} />
    </button>
  );
}

function NotificationBanner() {
  const asked = useSettings((s) => s.notificationsAsked);
  const enabled = useSettings((s) => s.notifyEnabled);
  const [state, setState] = useState<string | null>(null);
  useEffect(() => void notifications.permission().then(setState), []);
  // The iPhone asks by itself, see push.ts.
  if (platform === "ios" || asked || !enabled || state !== "default") return null;
  return (
    <div className="banner">
      <Icon name="bell" size={26} />
      <span><b>{tr`Turn on notifications`}</b><small>{tr`Know when someone writes to you`}</small></span>
      <Button onClick={() => void notifications.request().then((s) => (setSettings({ notificationsAsked: true }), setState(s)))}>{tr`Turn on`}</Button>
      <IconButton icon="close" size={18} label={tr`Not now`} onClick={() => setSettings({ notificationsAsked: true })} />
    </div>
  );
}

/* ---------- a chat ---------- */

function actionsFor(c: Chat): { left: SwipeAction[]; right: SwipeAction[] } {
  const unread = isUnread(c);
  return {
    left: [
      { label: unread ? tr`Read` : tr`Unread`, icon: unread ? "checks" : "chat", tone: "accent", run: () => attempt(() => (unread ? markRead(c.roomId, !getSettings().sendReadReceipts) : markUnread(c.roomId))) },
      { label: c.pinned ? tr`Unpin` : tr`Pin`, icon: c.pinned ? "unpin" : "pin", tone: "green", run: () => attempt(() => setPinned(c.roomId, !c.pinned)) },
    ],
    right: [
      { label: c.muted ? tr`Unmute` : tr`Mute`, icon: c.muted ? "bell" : "mute", tone: "orange", run: () => attempt(() => setMuted(c.roomId, !c.muted)) },
      { label: c.kind === "dm" ? tr`Delete` : tr`Leave`, icon: "trash", tone: "red", run: () => confirmLeave(c) },
      { label: c.archived ? tr`Unarchive` : tr`Archive`, icon: c.archived ? "unarchive" : "archive", tone: "grey", run: () => attempt(() => setArchived(c.roomId, !c.archived)) },
    ],
  };
}

const NO_PINS: string[] = [];
/** Draws again only when its own chat changes. `pins` are the pinned chats, for dragging them into order. */
export const ChatRow = memo(function ChatRow({ chat: c, pins = NO_PINS, onOpen }: { chat: Chat; pins?: string[]; onOpen?: () => void }) {
  const client = useClient();
  const active = useUi((s) => s.roomId === c.roomId);
  const draft = useDrafts((s) => s.drafts[draftKeyOf(client.getSafeUserId(), c.roomId)]);
  const [dropping, setDropping] = useState(false);
  const joined = c.membership === "join";
  const unread = isUnread(c);
  const acts = actionsFor(c);
  // Search results reuse this row but have no selection of their own.
  const picked = useUi((s) => (onOpen || !s.pickedChats || !joined ? null : s.pickedChats.has(c.roomId)));
  const pick = () => useUi.setState((s) => {
    const ids = new Set(s.pickedChats);
    if (!ids.delete(c.roomId)) ids.add(c.roomId);
    return { pickedChats: ids.size ? ids : null };
  });
  const open = (e: React.MouseEvent) => {
    if (joined && !onOpen && (picked !== null || e.metaKey || e.ctrlKey)) return pick();
    onOpen?.();
    useUi.getState().openRoom(c.roomId);
  };
  const menu = useContextTrigger((at) => {
    if (!joined || picked !== null) return;
    const items: MenuItem[] = [...acts.left, ...acts.right].filter((a) => a.tone !== "red" && !(c.archived && a.icon === "pin")).map((a) => ({ label: a.icon === "checks" ? tr`Mark as read` : a.icon === "chat" ? tr`Mark as unread` : a.label, icon: a.icon, onSelect: a.run }));
    for (const t of onOpen ? [] : listFolders(client)) {
      const inside = t.include.includes(c.roomId);
      const title = t.emoji ? `${t.emoji} ${t.title}` : t.title;
      items.push({
        label: inside ? tr`Remove from ${title}` : tr`Add to ${title}`, icon: "folder",
        onSelect: () => attempt(() => saveFolders(listFolders(client).map((f) => (f.id !== t.id ? f : { ...f, include: inside ? f.include.filter((x) => x !== c.roomId) : [...f.include, c.roomId], exclude: f.exclude.filter((x) => x !== c.roomId) })))),
      });
    }
    const red = acts.right.find((a) => a.tone === "red")!;
    if (c.kind !== "saved") items.push({ label: c.kind === "dm" ? tr`Delete chat` : c.kind === "channel" ? tr`Leave channel` : tr`Leave group`, icon: "trash", danger: true, separator: true, onSelect: red.run });
    if (!onOpen) items.push({ label: tr`Select`, icon: "ok", separator: true, onSelect: pick });
    // Holding a chat on a phone shows it straight away. With a mouse the preview is one click further.
    if (isTouch) return openMenu(items, at, <ChatPeek chat={c} />);
    items.unshift({ label: tr`Preview`, icon: "eye", onSelect: () => openMenu(items.slice(1), at, <ChatPeek chat={c} />) });
    openMenu(items, at);
  });
  const draggable = picked === null && !isTouch && c.pinned && pins.length > 1;
  const drop = (e: React.DragEvent) => {
    setDropping(false);
    const from = e.dataTransfer.getData("text/kite-chat");
    if (!from || from === c.roomId) return;
    e.preventDefault();
    const ids = [...pins];
    const target = ids.indexOf(c.roomId);
    const rest = ids.filter((x) => x !== from);
    rest.splice(target, 0, from);
    attempt(() => reorderPinned(rest));
  };
  const typing = c.typing.length > 0;
  const showDraft = !!draft && !active && joined;
  const row = (
    <button type="button" role={picked === null ? undefined : "checkbox"} aria-checked={picked ?? undefined} className="chat-row" data-active={(active && picked === null) || undefined} data-pinned={c.pinned || undefined} data-drop={dropping || undefined} data-id={c.roomId} onPointerDown={() => joined && warmNow(c.roomId)} onClick={open} {...menu}
      draggable={draggable} onDragStart={(e) => e.dataTransfer.setData("text/kite-chat", c.roomId)} onDragOver={(e) => draggable && e.dataTransfer.types.includes("text/kite-chat") && (e.preventDefault(), setDropping(true))} onDragLeave={() => setDropping(false)} onDrop={drop}>
      {picked !== null && <CheckMark checked={picked} />}
      <Avatar id={c.peerId ?? c.roomId} name={c.name} mxc={c.avatarMxc} kind={c.kind === "saved" ? "saved" : undefined} online={c.online} />
      <span className="chat-row-main">
        <span className="chat-row-top">
          {(c.kind === "channel" || c.kind === "group" || c.kind === "space") && <Icon name={c.kind === "channel" ? "channel" : "users"} size={15} />}
          <b>{c.name}</b>
          {c.muted && <Icon name="mute" size={14} className="muted-icon" />}
          <span className="chat-row-time">
            {c.lastOwn && !showDraft && <Icon name={c.lastOwn === "read" ? "checks" : c.lastOwn === "sent" ? "check" : c.lastOwn === "failed" ? "alert" : "clock"} size={16} className={`tick ${c.lastOwn}`} />}
            {listTime(c.ts)}
          </span>
        </span>
        <span className="chat-row-bottom">
          <span className="preview" data-typing={typing || undefined}>
            {typing ? <>{c.kind === "dm" ? tr`typing…` : tr`${client.getRoom(c.roomId)?.getMember(c.typing[0]!)?.name ?? tr`Someone`} is typing…`}</>
              : showDraft ? <><em>{tr`Draft:`} </em>{draft}</>
              : <>{c.previewInThread && <Icon name="threads" size={15} className="preview-thread" />}{c.previewSender && <span className="preview-sender">{c.previewSender}: </span>}{c.preview}</>}
          </span>
          {c.mentioned && joined && <MentionBadge />}
          {c.threadUnread > 0 && joined && <ThreadBadge count={c.threadUnread} muted={c.muted && !c.loudThreads} />}
          {unread ? <span className="badge" data-muted={c.muted || undefined} aria-label={tr`${c.unread} unread`}>{c.unread > 0 ? compactCount(c.unread) : ""}</span> : c.pinned && !c.threadUnread && <Icon name="pin" size={16} className="pin-icon" />}
        </span>
      </span>
    </button>
  );
  return isTouch && joined && picked === null ? <SwipeRow left={acts.left} right={c.kind === "saved" ? acts.right.filter((a) => a.tone !== "red") : acts.right}>{row}</SwipeRow> : row;
});
