import { tr } from "@/i18n";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useClient } from "@/matrix/client";
import { summarize } from "@/matrix/events";
import { inboxGroups, rank, recentGroups, settle, type InboxGroup, type RecentGroup } from "@/matrix/inbox";
import { markRead, setMuted, useChats, type Chat } from "@/matrix/rooms";
import { dueReminders, useReminders } from "@/matrix/reminders";
import { loadMoreThreads, markThreadRead, type ThreadItem } from "@/matrix/threads";
import { isTouch } from "@/platform";
import { getSettings, setSettings, useSettings } from "@/settings";
import { useContextTrigger } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { Avatar, Empty, MentionBadge, Spinner } from "@/ui/kit";
import { attempt, openMenu, useUi } from "@/ui/store";
import { listTime } from "@/ui/time";
import { ChatRow, isUnread } from "./ChatList";
import { Reminders } from "./Reminders";
import { ReadBadge, ThreadRow } from "./Threads";

const readChat = (roomId: string) => markRead(roomId, !getSettings().sendReadReceipts);
async function readAll(g: InboxGroup): Promise<void> {
  await Promise.all([isUnread(g.chat) && readChat(g.chat.roomId), ...g.threads.filter((t) => t.unread > 0).map(markThreadRead)]);
}
const fold = (roomId: string, folded: boolean) => setSettings({ foldedInbox: [...getSettings().foldedInbox.filter((id) => id !== roomId), ...(folded ? [roomId] : [])] });

/** Up and down through the rows of a list, with the arrow keys or J and K. Left and right go to `aside`, which says whether it used them. */
function useRowKeys(list: RefObject<HTMLElement | null>, now: unknown, aside?: (row: HTMLElement, left: boolean) => unknown) {
  const at = useRef(-1);
  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>(".chat-row, .thread-row, .inbox-head") ?? [])];
  // The row someone was on with the keyboard has been read and is gone. The next one takes its place.
  useEffect(() => {
    if (at.current >= 0 && document.activeElement === document.body) rows()[Math.min(at.current, rows().length - 1)]?.focus();
  }, [now]);
  return {
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const all = rows();
      const i = all.indexOf(document.activeElement as HTMLElement);
      const step = e.key === "ArrowDown" || e.key === "j" ? 1 : e.key === "ArrowUp" || e.key === "k" ? -1 : 0;
      if (step) all[Math.max(0, Math.min(all.length - 1, i + step))]?.focus();
      else if (!all[i] || !["ArrowLeft", "ArrowRight"].includes(e.key) || !aside?.(all[i], e.key === "ArrowLeft")) return;
      e.preventDefault();
    },
    onFocus: (e: React.FocusEvent) => void (at.current = rows().indexOf(e.target as HTMLElement)),
    onBlur: (e: React.FocusEvent) => void (e.relatedTarget && (at.current = -1)),
  };
}

/** Everything unread: chats with people first, then groups with their threads underneath. */
export function Inbox({ threads, loading }: { threads: ThreadItem[]; loading: boolean }) {
  const chats = useChats((s) => s.chats);
  const looking = useUi((s) => s.tab === "threads");
  const shown = useUi((s) => (s.info.findLast((p) => p.type === "thread") as { threadId: string } | undefined)?.threadId ?? s.roomId);
  const list = useRef<HTMLDivElement>(null);
  const order = useRef<{ groups: string[]; rows: string[] }>({ groups: [], rows: [] });
  const groups = useMemo(() => {
    // As in Zulip, a new reply lifts its thread, but chats don't move while someone is pointing at one.
    const held = !isTouch && !!list.current?.matches(":hover, :focus-within");
    // Only something that was listed can stay. A chat opened from elsewhere doesn't come in.
    const open = looking && shown && order.current.rows.includes(shown) ? shown : null;
    const now = inboxGroups(chats.values(), threads, open);
    const sorted = held ? [0, 1, 2].flatMap((p) => settle(now.filter((g) => rank(g) === p), order.current.groups, (g) => g.chat.roomId)) : now;
    order.current = { groups: sorted.map((g) => g.chat.roomId), rows: sorted.flatMap((g) => [...(g.main ? [g.chat.roomId] : []), ...g.threads.map((t) => t.id)]) };
    return sorted;
  }, [chats, threads, shown, looking]);

  const keys = useRowKeys(list, groups, (row, folded) => row.dataset.fold && (fold(row.dataset.fold, folded), true));
  const due = useReminders((s) => dueReminders(s).length);
  if (!groups.length && !due) return <>{loading ? <div className="center"><Spinner size={22} /></div> : <Empty icon="ok" title={tr`You've read everything`}>{tr`Unread chats and threads show here together, until you've read them.`}</Empty>}<Reminders /></>;
  return (
    <div ref={list} className="inbox" {...keys}>
      <Reminders />
      {groups.map((g) => (g.threads.length || g.elsewhere ? <Group key={g.chat.roomId} g={g} /> : <ChatRow key={g.chat.roomId} chat={g.chat} />))}
    </div>
  );
}

/** The name of a chat above its threads. A click folds them away. */
function GroupHead({ chat: c, count = 0, folded, onFold, onRead, children }: { chat: Chat; count?: number; folded: boolean; onFold?: () => void; onRead: () => Promise<unknown>; children?: ReactNode }) {
  const openChat = () => useUi.getState().openRoom(c.roomId);
  const menu = useContextTrigger((at) => openMenu([
    { label: tr`Open chat`, icon: "chat", onSelect: openChat },
    ...(count || (onFold && c.markedUnread) ? [{ label: tr`Mark all as read`, icon: "checks" as const, onSelect: () => attempt(onRead) }] : []),
    { label: c.muted ? tr`Unmute` : tr`Mute`, icon: c.muted ? "bell" : "mute", onSelect: () => attempt(() => setMuted(c.roomId, !c.muted)) },
  ], at));
  return (
    <button type="button" className="inbox-head" data-fold={onFold && c.roomId} aria-expanded={!folded} onClick={onFold ?? openChat} {...menu}>
      <Avatar id={c.peerId ?? c.roomId} name={c.name} mxc={c.avatarMxc} size={28} />
      <b dir="auto">{c.name}</b>
      {c.muted && <Icon name="mute" size={14} />}
      {children}
      <ReadBadge count={count} muted={c.muted && !c.loudThreads} onRead={onRead} />
      {onFold && <Icon name="down" size={18} className="inbox-fold" />}
    </button>
  );
}

/** The threads of every chat, one line each: those that are open or have something unread. "Show more" brings the others. */
export function Recent({ threads, query, older }: { threads: ThreadItem[]; query: string; older: ReadonlySet<string> }) {
  const client = useClient();
  const chats = useChats((s) => s.chats);
  const foldedInbox = useSettings((s) => s.foldedInbox);
  const list = useRef<HTMLDivElement>(null);
  /** The chats that show everything. */
  const [all, setAll] = useState<ReadonlySet<string>>(new Set());
  /** Whether chats are listed in which every thread is done. */
  const [finished, setFinished] = useState(false);
  const showAll = (roomId: string, on: boolean) => setAll((s) => new Set(on ? [...s, roomId] : [...s].filter((id) => id !== roomId)));
  const [open, closed] = useMemo(() => {
    const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const groups = recentGroups(chats, threads, words.length ? (t, chat) => {
      const about = `${t.name || summarize(t.root, client.getRoom(t.roomId)!)} ${chat.name}`.toLocaleLowerCase();
      return words.every((w) => about.includes(w));
    } : undefined);
    return [groups.filter((g) => g.threads.length), groups.filter((g) => !g.threads.length)];
  }, [chats, threads, query]);
  const keys = useRowKeys(list, open, (row, folded) => row.dataset.fold && (fold(row.dataset.fold, folded), true));
  if (query.trim() && !open.length) return <Empty icon="search" title={tr`No such thread`} />;
  const more = (label: string, onClick: () => void) => <button type="button" className="thread-row more" onClick={onClick}>{label}</button>;
  const section = ({ chat: c, threads: some, hidden }: RecentGroup, everything: boolean) => {
    const folded = !query && foldedInbox.includes(c.roomId);
    const wide = everything || all.has(c.roomId);
    return (
      <section key={c.roomId} className="inbox-group">
        <GroupHead chat={c} count={folded ? some.reduce((n, t) => n + t.unread, 0) : 0} folded={folded} onFold={query ? undefined : () => fold(c.roomId, !folded)} onRead={() => Promise.all(some.filter((t) => t.unread > 0).map(markThreadRead))}>
          {(c.mentionedHere || (folded && some.some((t) => t.mentioned))) && <MentionBadge />}
        </GroupHead>
        {!folded && <div className="inbox-rows">
          {some.map((t) => <ThreadRow key={t.id} t={t} place="recent" />)}
          {wide && hidden.map((t) => <ThreadRow key={t.id} t={t} place="recent" />)}
          {!query && (wide ? older.has(c.roomId) : hidden.length > 0 || older.has(c.roomId)) && more(tr`Show more`, () => {
            // What's here already comes first. Another press asks the server for older ones.
            if (wide || !hidden.length) attempt(() => loadMoreThreads(c.roomId));
            showAll(c.roomId, true);
          })}
          {!query && wide && !everything && hidden.length > 0 && more(tr`Show less`, () => showAll(c.roomId, false))}
        </div>}
      </section>
    );
  };
  return (
    <div ref={list} className="inbox recent" {...keys}>
      {open.map((g) => section(g, false))}
      {finished && closed.map((g) => section(g, true))}
      {closed.length > 0 && <div className="inbox-group">{more(finished ? tr`Show fewer chats` : tr`Show more chats`, () => setFinished(!finished))}</div>}
    </div>
  );
}

function Group({ g }: { g: InboxGroup }) {
  const { chat: c } = g;
  const folded = useSettings((s) => s.foldedInbox.includes(c.roomId));
  const active = useUi((s) => s.roomId === c.roomId && !s.info.some((p) => p.type === "thread"));
  const openChat = () => useUi.getState().openRoom(c.roomId);
  return (
    <section className="inbox-group">
      <GroupHead chat={c} count={g.count} folded={folded} onFold={() => fold(c.roomId, !folded)} onRead={() => readAll(g)}>
        {folded && c.mentioned && <MentionBadge />}
      </GroupHead>
      {!folded && (
        <div className="inbox-rows">
          {g.main && (
            <button type="button" className="thread-row" data-active={active || undefined} onClick={openChat}>
              <span className="thread-main">
                <span className="thread-top"><b><Icon name="chat" size={15} /> {tr`In the chat`}</b><time>{listTime(c.ts)}</time></span>
                <span className="thread-last"><span dir="auto">{c.previewInThread ? tr`New messages` : `${c.previewSender ? `${c.previewSender}: ` : ""}${c.preview}`}</span>{c.mentionedHere && <MentionBadge />}<ReadBadge count={c.unread} dot={c.markedUnread} muted={c.muted} onRead={() => readChat(c.roomId)} /></span>
              </span>
            </button>
          )}
          {g.threads.map((t) => <ThreadRow key={t.id} t={t} place="inbox" />)}
          {g.elsewhere > 0 && (
            <button type="button" className="thread-row" onClick={() => useUi.getState().pushInfo({ type: "threads", roomId: c.roomId })}>
              <span className="thread-main"><span className="thread-last"><span>{tr`In older threads`}</span>{c.mentioned && !c.mentionedHere && !g.threads.some((t) => t.mentioned) && <MentionBadge />}<ReadBadge count={g.elsewhere} muted={c.muted} /></span></span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}
