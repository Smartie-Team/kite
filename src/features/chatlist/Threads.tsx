import { tr } from "@/i18n";
import type { MatrixEvent } from "matrix-js-sdk";
import { useEffect, useRef, useState } from "react";
import { useClient } from "@/matrix/client";
import { memberName, summarize } from "@/matrix/events";
import { askName, chatLink, useChat } from "@/matrix/rooms";
import { loadMoreThreads, loadThreads, markThreadRead, useThreads, type ThreadItem } from "@/matrix/threads";
import { isQuiet } from "@/matrix/threadNotify";
import { Icon } from "@/ui/Icon";
import { useContextTrigger, useLayout } from "@/ui/hooks";
import { MentionBadge, Button, Empty, SearchField, Spinner } from "@/ui/kit";
import { attempt, openMenu, useUi, type MenuItem } from "@/ui/store";
import { compactCount, listTime, plural } from "@/ui/time";
import { copyText, isTouch } from "@/platform";
import { DoneIcon, threadItems } from "../chat/threadActions";
import { Page } from "../info/InfoPanel";
import { ChatPeek } from "./ChatPeek";
import { Inbox, Recent } from "./Inbox";
import { Mentions } from "./Mentions";
import { SwipeRow } from "./SwipeRow";
import { Pager, TabMark } from "@/ui/Pager";

const SHOWS = ["unread", "recent", "mentions"] as const;
type Show = (typeof SHOWS)[number];

/** Kept while another tab is open. A new start begins with what's unread. */
let lastShow: Show = "unread";

/** What's unread, and next to it the threads of every chat. */
export function Threads() {
  const { items, loading, failed, older } = useThreads();
  const [show, setShow] = useState<Show>(lastShow);
  const [query, setQuery] = useState("");
  const seen = useUi((s) => s.tab === "threads");
  const list = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const pick = (id: Show) => setShow((lastShow = id));
  useEffect(() => {
    if (seen) void loadThreads();
  }, [seen]);
  const tab = (id: Show, label: string) => <button type="button" role="tab" aria-selected={show === id} onClick={() => pick(id)}>{label}</button>;
  return (
    <div className="pane">
      <header className="list-header" data-tauri-drag-region><h1>{tr`Inbox`}</h1>
        <div ref={strip} className="segmented" role="tablist"><TabMark />{tab("unread", tr`Unread`)}{tab("recent", tr`Recent`)}{tab("mentions", tr`Mentions`)}</div>
      </header>
      <Pager ids={SHOWS} current={show} onChange={pick} strip={strip} keep page={(id) => id === "unread" ? <div className="scroll thread-list"><Inbox threads={items} loading={loading} /></div> : id === "mentions" ? <div className="scroll thread-list"><Mentions threads={items} /></div> : <>
        {items.length > 0 && <div className="list-search page-top"><SearchField value={query} onChange={setQuery} placeholder={tr`Find a thread or chat`} onKeyDown={(e) => {
          if (e.key === "Escape" && query) (e.preventDefault(), e.stopPropagation(), setQuery(""));
          else if (e.key === "ArrowDown") (e.preventDefault(), list.current?.querySelector<HTMLElement>(".thread-row")?.focus());
        }} /></div>}
        <div ref={list} className="scroll thread-list">
          {items.length ? <Recent threads={items} query={query} older={older} />
            : loading ? <div className="center"><Spinner size={22} /></div>
            : failed ? <Empty icon="alert" title={tr`Couldn't load the threads`}><Button onClick={() => void loadThreads()}>{tr`Try again`}</Button></Empty>
            : <NoThreads />}
        </div>
      </>} />
    </div>
  );
}

const NoThreads = () => <Empty icon="threads" title={tr`No threads yet`}>{tr`A thread keeps the talk about one message in one place. To start one, hold a message and pick “Reply in thread”.`}</Empty>;

/** The threads of one chat. */
export function ChatThreads({ roomId, onBack, root }: { roomId: string; onBack: () => void; root?: boolean }) {
  const { items, loading, failed, more } = useThreads(roomId);
  const name = useChat(roomId)?.name;
  useEffect(() => void loadThreads(roomId), [roomId]);
  return (
    <Page title={name ?? tr`Threads`} subtitle={name && tr`Threads`} onBack={onBack} root={root}>
      <div className="thread-list">
        {items.filter((t) => !t.done).map((t) => <ThreadRow key={t.id} t={t} />)}
        {items.some((t) => t.done) && <h3 className="thread-heading">{tr`Done`}</h3>}
        {items.filter((t) => t.done).map((t) => <ThreadRow key={t.id} t={t} />)}
        {loading && !items.length && <div className="center"><Spinner size={22} /></div>}
        {!loading && !items.length && (failed ? <Empty icon="alert" title={tr`Couldn't load the threads`} /> : <NoThreads />)}
        {more && <Button variant="plain" onClick={() => attempt(() => loadMoreThreads(roomId))}>{tr`Show older`}</Button>}
      </div>
    </Page>
  );
}

/** The number of unread messages. A click marks them as read without opening anything. */
export function ReadBadge({ count, dot, muted, onRead }: { count: number; dot?: boolean; muted?: boolean; onRead?: () => Promise<unknown> }) {
  if (!count && !dot) return null;
  const read = onRead && !isTouch ? { title: tr`Mark as read`, "data-reads": true, onClick: (e: React.MouseEvent) => (e.stopPropagation(), attempt(onRead)) } : {};
  return <span className="badge" data-muted={muted || undefined} {...read}>{count ? compactCount(count) : ""}</span>;
}

/** `place` is "inbox" among what's unread, "recent" for a single line under the chat's name, and nothing in the list of one chat. */
export function ThreadRow({ t, place }: { t: ThreadItem; place?: "inbox" | "recent" }) {
  const room = useClient().getRoom(t.roomId)!;
  const chat = useChat(t.roomId);
  const compact = useLayout() === "compact";
  const ui = useUi.getState();
  const active = useUi((s) => s.info.some((p) => p.type === "thread" && p.threadId === t.id));
  const open = () => {
    // On a phone the thread comes straight on top, so going back returns to this list.
    if (!compact && ui.roomId !== t.roomId) ui.openRoom(t.roomId);
    if (compact || !place) return ui.pushInfo({ type: "thread", roomId: t.roomId, threadId: t.id });
    useUi.setState({ info: [{ type: "thread", roomId: t.roomId, threadId: t.id }] });
  };
  const menu = useContextTrigger((at) => {
    const items: MenuItem[] = [
    ...threadItems(room, t.root),
    { label: tr`Show in chat`, icon: "chat", onSelect: () => useUi.getState().openRoom(t.roomId, t.id) },
    { label: tr`Copy link`, icon: "link", onSelect: () => attempt(() => copyText(chatLink(room, t.id)), tr`Link copied`) },
    ...(t.unread > 0 ? [{ label: tr`Mark as read`, icon: "checks", onSelect: () => attempt(() => markThreadRead(t)) }] : []),
    ];
    const peek = chat && <ChatPeek chat={chat} thread={{ id: t.id, name: t.name || summarize(t.root, room), open }} />;
    if (isTouch) return openMenu(items, at, peek);
    openMenu([{ label: tr`Preview`, icon: "eye", onSelect: () => openMenu(items, at, peek) }, ...items], at);
  });
  const dm = chat?.kind === "dm";
  const writer = t.last?.getSender();
  useEffect(() => void (writer && askName(room, writer)), [room, writer]);
  const who = (id: string | undefined) => (id === room.myUserId ? tr`You` : memberName(room, id));
  // With one other person, who wrote it only needs saying when it was you.
  const said = (ev: MatrixEvent) => (dm && ev.getSender() !== room.myUserId ? "" : `${who(ev.getSender())}: `) + summarize(ev, room);
  const badge = <>{t.mentioned && <MentionBadge />}<ReadBadge count={t.unread} muted={t.level === "chat" ? chat?.muted : isQuiet(t.level)} onRead={() => markThreadRead(t)} /></>;
  const title = t.name || summarize(t.root, room);
  const quiet = isQuiet(t.level) && <Icon name="mute" size={14} className="muted-icon" />;
  const row = (
    <button type="button" className="thread-row" data-active={active || undefined} data-done={!!t.done || undefined} data-unread={t.unread > 0 || undefined} onClick={open} {...menu}>
      <span className="thread-main">
        <span className="thread-top"><b dir="auto" data-named={!!t.name || undefined}>{t.done && <DoneIcon />}{place === "recent" ? title.replace(/^(🖼|📹|📎) /u, "") : title}</b>{quiet}{place === "recent" && badge}<time>{listTime(t.ts)}</time></span>
        {place !== "recent" && t.last && <span className="thread-last"><span dir="auto">{said(t.last)}</span>{badge}</span>}
        {(!place || (place === "inbox" && !t.last)) && <span className="thread-foot"><small>{plural(t.count, "reply", "replies")}</small>{!t.last && badge}</span>}
      </span>
    </button>
  );
  return place && isTouch && t.unread > 0 ? <SwipeRow left={[{ label: tr`Read`, icon: "checks", tone: "accent", run: () => attempt(() => markThreadRead(t)) }]} right={[]}>{row}</SwipeRow> : row;
}
