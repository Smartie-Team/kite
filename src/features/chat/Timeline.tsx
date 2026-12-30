import { tr } from "@/i18n";
import { sendReceipt } from "@/matrix/receipts";
import { isAway } from "@/ui/away";
import { fitEdges, floorOf } from "./edges";
import { landsAtStart } from "./endScroll";
import { arrive, tailOf, type Tail } from "./flight";
import { Direction, EventType, KnownMembership, Method, ReceiptType, type IContextResponse, type MatrixEvent, type Room } from "matrix-js-sdk";
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { caughtUp, getClient, onceUpToDate } from "@/matrix/client";
import { isMessageLike, memberName } from "@/matrix/events";
import { isReadByOthers, localUnread, threadPlace, threadUnread, useChat } from "@/matrix/rooms";
import { lastThreaded, ownReceipt, readIndex, sawStrays, settleStrays } from "@/matrix/strays";
import { isQuiet, threadLevel } from "@/matrix/threadNotify";
import { cancelUpload, retryUpload, useUploads, type PendingUpload } from "@/matrix/messages";
import { isAppFocused, lookingSince } from "@/platform";
import { useLocked } from "@/lock";
import { getSettings, useSettings } from "@/settings";
import { useEvent } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { Avatar, Button, ProgressRing, Spinner } from "@/ui/kit";
import { openModal, toast, useUi } from "@/ui/store";
import { compactCount, dayLabel, fileSize, plural } from "@/ui/time";
import { albumRowHeight, albumRows } from "./content";
import { DateJump } from "./DateJump";
import { useMentions } from "./mentions";
import { NextUnread } from "./NextUnread";
import { MessageRow, messageSignature, type MessageContext } from "./Message";
import { useDays, useTimeline, type Group, type ReadPlace } from "./timelineModel";

export interface TimelineHandle {
  jump(eventId: string): void;
  toBottom(): void;
}
interface Props {
  room: Room;
  threadId: string | null;
  ctx: Omit<MessageContext, "jump">;
  focusEventId: string | null;
  focusNonce: number;
  /** Only looking: nothing gets marked as read. */
  peek?: boolean;
  ref?: Ref<TimelineHandle>;
}

export function Timeline({ room, threadId, ctx: base, focusEventId, focusNonce, peek, ref }: Props) {
  const client = getClient();
  const me = client.getSafeUserId();
  const opened = useRef(false);
  const toDivider = () => {
    const el = inner.current?.querySelector(".unread-divider");
    el?.scrollIntoView({ block: "start", behavior: "instant" });
    return !!el;
  };
  const [start] = useState<ReadPlace | null>(() => (focusEventId ? null : threadId ? { reaches: (events) => threadPlace(room, threadId, events) !== undefined } : readPlace(room, me)));
  // The unread divider stays where it was when the chat was opened.
  const [unreadAfter, setUnreadAfter] = useState<string | null>(() => start?.id ?? null);
  // Up to where it has been read, which moves on while someone reads. Without unread messages that's the end.
  const [readTo, setReadTo] = useState<{ id: string; ts: number } | null>(() => {
    const at = start?.id ? room.findEventById(start.id) : focusEventId || start?.far || threadId ? null : room.getLiveTimeline().getEvents().at(-1);
    return at ? { id: at.getId()!, ts: at.getTs() } : null;
  });
  const api = useTimeline(room, threadId, focusEventId, start, (id) => {
    setUnreadAfter(id);
    setReadTo({ id, ts: room.findEventById(id)?.getTs() ?? 0 });
    opened.current = false;
  }, () => bottom.current.fromBottom < 60 || !!goingDown.current);
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const selection = useUi((s) => (s.selection?.roomId === room.roomId ? s.selection.ids : null));
  const uploads = useUploads((s) => s.uploads).filter((u) => u.roomId === room.roomId && u.threadId === threadId);

  const days = useDays(api, room, unreadAfter, me, threadId);

  /* ----- jumping ----- */

  const lastId = api.events.at(-1)?.getId() ?? null;
  const pendingJump = useRef<{ id: string; flash: boolean } | null>(focusEventId ? { id: focusEventId, flash: !useUi.getState().focusQuiet } : null);
  const scrollToId = (id: string, flash: boolean, smooth: boolean, middle = flash): boolean => {
    const el = inner.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"], [data-ids~="${CSS.escape(id)}"]`);
    if (!el) return false;
    el.scrollIntoView({ block: middle ? "center" : "start", behavior: smooth && !getSettings().reduceMotion ? "smooth" : "instant" });
    if (flash) {
      setHighlight(id);
      setTimeout(() => setHighlight((h) => (h === id ? null : h)), 1600);
    }
    return true;
  };
  /** A deleted message isn't drawn, nor is a reaction. The message after it is, or else the one before. */
  const landAt = (wanted: string, flash: boolean, smooth: boolean): string | undefined => {
    const ids = api.events.map((e) => e.getId()!);
    const at = ids.indexOf(wanted);
    return [wanted, ...(at < 0 ? [] : [...ids.slice(at + 1), ...ids.slice(0, at).reverse()])].find((id) => scrollToId(id, flash, smooth));
  };
  /** Where the down button leads back to after following a reply, as in Telegram. */
  const cameFrom = useRef<string[]>([]);
  const goingDown = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** What's passed on the way to a message isn't seen. */
  const landsBy = useRef(0);
  /** Counts what someone asked to see, so that a slower answer to an earlier wish doesn't move the chat any more. */
  const wish = useRef(0);
  const jump = useEvent((id: string) => {
    wish.current++;
    held.current = null;
    // Still on the way to the newest message, it would be pulled back there.
    clearTimeout(goingDown.current);
    goingDown.current = undefined;
    landsBy.current = performance.now() + 1000;
    if (landAt(id, true, true)) return;
    pendingJump.current = { id, flash: true };
    api.focus(id).catch(() => {
      pendingJump.current = null;
      toast(tr`Couldn't find that message. It may have been deleted.`);
    });
  });
  const follow = useEvent((id: string) => {
    const here = lastVisible();
    if (here && here !== id) cameFrom.current.push(here);
    jump(id);
  });
  const toBottom = useEvent(() => {
    const asked = ++wish.current;
    held.current = null;
    guessed.current = false;
    cameFrom.current = [];
    setUnreadAfter(null);
    if (api.live) {
      const s = scroller.current;
      if (!s) return;
      // A smooth scroll aims at where the end is now. What's being sent moves the end, so make sure of it afterwards.
      const near = Math.abs(s.scrollTop) < 60;
      s.scrollTo({ top: 0, behavior: near || getSettings().reduceMotion ? "instant" : "smooth" });
      clearTimeout(goingDown.current);
      goingDown.current = setTimeout(() => {
        goingDown.current = undefined;
        if (s.scrollTop) s.scrollTo({ top: 0, behavior: "instant" });
      }, near ? 300 : 700);
    } else {
      pendingJump.current = null;
      void api.focus(null).then(() => asked === wish.current && scroller.current?.scrollTo({ top: 0 }));
    }
  });
  /** The down button: back to where a reply was followed from, else to the newest message, whose start comes first if it's tall. */
  const goDown = useEvent(() => {
    const s = scroller.current;
    if (!s) return;
    const visible = { top: s.getBoundingClientRect().top + (parseFloat(s.style.paddingTop) || 0), bottom: floorOf(s) };
    for (let id = cameFrom.current.pop(); id; id = cameFrom.current.pop()) {
      const el = inner.current?.querySelector(`[data-id="${CSS.escape(id)}"]`);
      if (el && el.getBoundingClientRect().bottom > visible.bottom + 1) {
        held.current = null;
        return el.scrollIntoView({ block: "end", behavior: getSettings().reduceMotion ? "instant" : "smooth" });
      }
    }
    const last = [...(inner.current?.querySelectorAll<HTMLElement>(".message-slot") ?? [])].at(-1);
    if (!api.live || !last || !landsAtStart(last.getBoundingClientRect(), visible)) return toBottom();
    held.current = null;
    last.scrollIntoView({ block: "start", behavior: getSettings().reduceMotion ? "instant" : "smooth" });
  });
  const lastVisible = (): string | undefined => {
    const s = scroller.current;
    if (!s) return;
    const limit = floorOf(s) + 1;
    return [...(inner.current?.querySelectorAll<HTMLElement>("[data-id]") ?? [])].findLast((e) => e.getBoundingClientRect().bottom <= limit)?.dataset.id;
  };
  useImperativeHandle(ref, () => ({ jump, toBottom }), []);
  const firstNonce = useRef(focusNonce);
  useEffect(() => {
    if (focusNonce === firstNonce.current) return;
    if (focusEventId) jump(focusEventId);
  }, [focusNonce]);

  /** Those not on screen yet, marked at the edge. */
  const unseen = useMemo(() => {
    if (!readTo) return new Set<string>();
    const at = api.events.findIndex((e) => e.getId() === readTo.id);
    return new Set(api.events.filter((e, i) => (at >= 0 ? i > at : e.getTs() > readTo.ts) && e.getSender() !== me && isMessageLike(e)).map((e) => e.getId()!));
  }, [readTo, api.tick, api.events.length, lastId]);
  const mentions = useMentions(client, room, api.events, api.tick, { on: base.isGroup && !peek, unseen, readTs: readTo?.ts, reached: !!threadId || api.live });

  /** The line is at the top of what's here, because the thread hasn't loaded back to where reading stopped. */
  const guessed = useRef(false);
  /** The place to come back to. More messages may still arrive around it, so it's held until the chat has filled up. */
  const held = useRef<{ /** Without one it's the line above the unread messages. */ id?: string; middle?: boolean; until: number } | null>(null);
  /**
   * Opened from what this device had saved, before the server said what's new. Another device may have read further, and then
   * the line belongs there, unless someone has started to scroll.
   */
  const early = useRef(!caughtUp());
  useEffect(() => {
    let over: ReturnType<typeof setTimeout>;
    const look = () => (over = caughtUp() ? setTimeout(() => (early.current = false), 3000) : setTimeout(look, 500));
    look();
    return () => clearTimeout(over);
  }, []);
  useEffect(() => {
    const s = scroller.current;
    const letGo = () => {
      held.current = null;
      early.current = false;
      guessed.current = false;
      clearTimeout(goingDown.current);
      goingDown.current = undefined;
    };
    // The pointer is for whoever drags the scroll bar.
    const byHand = ["touchstart", "pointerdown", "wheel", "keydown"];
    for (const e of byHand) s?.addEventListener(e, letGo, { passive: true });
    return () => byHand.forEach((e) => s?.removeEventListener(e, letGo));
  }, [api.loading]);
  /*
   * What came while nobody was looking gets the line, and whoever was at the end comes back to it instead of to the newest
   * message. Otherwise all of it would be read at once, without anyone having seen it. The same goes for what the server
   * sends after coming back or starting again.
   */
  const unreadFrom = useRef("");
  const newest = useRef("");
  const toLine = useRef(false);
  const bottom = useRef<{ key: string | null; height: number; fromBottom: number; follows: boolean }>({ key: null, height: 0, fromBottom: 0, follows: false });
  useLayoutEffect(() => {
    if (peek || !readTo || !opened.current || guessed.current || pendingJump.current) return;
    const events = api.events;
    // The SDK empties a thread while it loads it.
    if (!events.length) return;
    // Someone may have read on in another place meanwhile.
    const at = events.findIndex((e) => e.getId() === readTo.id);
    const place = threadId ? threadPlace(room, threadId, events) : events[readIndex(room, me, events)]?.getId();
    const elsewhere = place === null ? events.findLastIndex((e) => e.getId()?.startsWith("$")) : events.findIndex((e) => e.getId() === place);
    const to = events[elsewhere];
    if (unseen.size && to && elsewhere > at && (at >= 0 || to.getTs() > readTo.ts)) {
      const rest = events.slice(elsewhere + 1).some((e) => unseen.has(e.getId()!));
      // The line stays put for what was just read right here, and goes along with what was read on another device.
      const here = events.findIndex((e) => e.getId() === lastSent.current);
      const other = events.slice(here + 1, elsewhere + 1).some((e) => unseen.has(e.getId()!));
      mentions.drop(events.slice(here + 1, elsewhere + 1).map((e) => e.getId()!));
      if (!rest) setUnreadAfter(null);
      else if (other) setUnreadAfter(to.getId()!);
      // A thread that has loaded afresh may not go back to where someone was.
      const lost = at < 0 && Date.now() - lookingSince() < 10_000;
      if (other && (early.current || lost)) {
        if (rest) toLine.current = true;
        else {
          held.current = null;
          scroller.current?.scrollTo({ top: 0, behavior: "instant" });
        }
      }
      return setReadTo({ id: to.getId()!, ts: to.getTs() });
    }
    const known = newest.current && events.findIndex((e) => e.getId() === newest.current);
    newest.current = events.findLast((e) => e.getId()?.startsWith("$"))?.getId() ?? "";
    const added = known === "" ? undefined : events.slice(known + 1).find((e) => unseen.has(e.getId()!));
    const missed = !!added && (!isAppFocused() || added.getTs() < lookingSince());
    const first = events.findIndex((e) => unseen.has(e.getId()!));
    const above = events[first - 1]?.getId() ?? readTo.id;
    const fresh = missed && !unseen.has(unreadFrom.current) && unreadAfter !== above;
    unreadFrom.current = events[first]?.getId() ?? "";
    if (missed && (bottom.current.fromBottom < 60 || goingDown.current)) toLine.current = true;
    // The line has to be drawn first.
    if (fresh) return setUnreadAfter(above);
    if (toLine.current && toDivider()) held.current = { until: performance.now() + 2500 };
    toLine.current = false;
  }, [unseen, days]);
  useLayoutEffect(() => {
    if (held.current && performance.now() < held.current.until) held.current.id ? scrollToId(held.current.id, false, false, held.current.middle) : toDivider();
    if (api.loading || !days.length) return;
    if (pendingJump.current) {
      const { id: wanted, flash } = pendingJump.current;
      const id = landAt(wanted, flash, false);
      if (id) {
        pendingJump.current = null;
        opened.current = true;
        held.current = { id, middle: flash, until: performance.now() + 2500 };
      }
      return;
    }
    if (opened.current && !guessed.current) return;
    // How far a thread was read shows once its replies are here.
    if (threadId && (!readTo || guessed.current)) {
      const further = api.canLoadOlder || !room.getThread(threadId)?.initialEventsFetched;
      const place = threadPlace(room, threadId, api.events, !further);
      const more = place === undefined && further;
      if (guessed.current && more) return;
      guessed.current = more;
      opened.current = false;
      const after = place === undefined ? api.events[0]! : place ? api.events.find((e) => e.getId() === place)! : null;
      const last = after ?? api.events.findLast((e) => e.getId()?.startsWith("$"));
      if (last) setReadTo({ id: last.getId()!, ts: last.getTs() });
      if (after && after.getId() !== unreadAfter) return setUnreadAfter(after.getId()!);
      if (!after) setUnreadAfter(null);
    }
    opened.current = true;
    // The line is drawn for these. Otherwise they'd be taken for new ones after the first few are read, and the line moved down.
    newest.current = api.events.findLast((e) => e.getId()?.startsWith("$"))?.getId() ?? "";
    unreadFrom.current = api.events.find((e) => unseen.has(e.getId()!))?.getId() ?? "";
    fitEdges(scroller.current?.closest(".chat"));
    if (toDivider()) held.current = { until: performance.now() + 2500 };
  }, [days, api.loading]);

  /*
   * The scroller is column-reverse, so offsets count up from the newest message:
   * loading history above never moves what you're reading. Only growth below needs compensating.
   */
  const keepPlace = useEvent(() => {
    const s = scroller.current;
    const i = inner.current;
    if (!s || !i) return;
    // From the start of a message to the bottom edge. Older history arriving at the same time doesn't count that way,
    // and the message's own growth does: one line while it's being decrypted can turn into sixty.
    const below = (el: HTMLElement) => i.getBoundingClientRect().bottom - el.getBoundingClientRect().top;
    const prev = bottom.current;
    // At the end of what's loaded, but not of the chat, someone isn't following it. A chat that opened at a message, with
    // nothing after it yet, went along to the newest one.
    if (prev.key && (prev.fromBottom > 60 || !prev.follows) && !goingDown.current) {
      const el = i.querySelector<HTMLElement>(`[data-id="${CSS.escape(prev.key)}"]`);
      const added = el ? below(el) - prev.height : 0;
      if (added > 0) s.scrollTop -= added;
    }
    const last = [...i.querySelectorAll<HTMLElement>("[data-id]")].at(-1);
    bottom.current = { key: last?.dataset.id ?? null, height: last ? below(last) : 0, fromBottom: -s.scrollTop, follows: api.follows };
  });
  useLayoutEffect(keepPlace, [lastId, days]);
  // Link previews and the like come later. The browser reports them before it paints, so nothing is seen to move.
  useEffect(() => {
    if (!inner.current) return;
    const o = new ResizeObserver(keepPlace);
    o.observe(inner.current);
    return () => o.disconnect();
  }, [api.loading]);

  // New messages push the chat up smoothly. Only at the bottom, and only for what's added at the end.
  const tail = useRef<Tail>({ el: null, y: 0 });
  const replaced = useRef(0);
  useLayoutEffect(() => {
    const i = inner.current;
    if (!i || peek) return;
    const before = tail.current;
    const now = tailOf(i);
    tail.current = now;
    if (before.el === now.el || !before.el || !now.el) return;
    // An upload that's done turns into the message itself. That isn't something new.
    if (!before.el.isConnected) return void (replaced.current = performance.now());
    if (!api.live || !api.settled || toLine.current || performance.now() < (held.current?.until ?? 0) || performance.now() - replaced.current < 600 || -(scroller.current?.scrollTop ?? 0) > 60) return;
    if (before.el.compareDocumentPosition(now.el) & Node.DOCUMENT_POSITION_FOLLOWING) {
      // Almost at the end counts as the end, or the new message would land half under the text field.
      const s = scroller.current!;
      const rest = goingDown.current ? 0 : -s.scrollTop;
      if (rest > 0) s.scrollTop = 0;
      arrive(i, before, now, rest);
    }
  }, [lastId, days, uploads.length]);

  /* ----- scrolling: load more, read receipts, the down button ----- */

  const pullForNext = useSettings((s) => s.pullForNext);

  const lastSent = useRef<string | null>(null);
  const markSeen = useEvent(() => {
    const s = scroller.current;
    // Behind the passcode or another screen nobody sees it.
    if (peek || !s || !isAppFocused() || api.loading || guessed.current || isAway(s)) return;
    const wait = landsBy.current - performance.now();
    if (wait > 0) {
      clearTimeout(timer.current);
      timer.current = setTimeout(markSeen, wait);
      return;
    }
    const limit = floorOf(s);
    if (inner.current) mentions.look(inner.current, s.getBoundingClientRect().top + (parseFloat(s.style.paddingTop) || 0), limit);
    const rows = [...(inner.current?.querySelectorAll<HTMLElement>("[data-id]") ?? [])];
    let id: string | undefined;
    if (-s.scrollTop < 30 && api.live) id = [...api.events].reverse().find((e) => e.getId()?.startsWith("$"))?.getId();
    else for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.getBoundingClientRect().top < limit - 20) { id = rows[i]!.dataset.readId; break; }
    if (!id || !id.startsWith("$")) return;
    const now = api.events.findIndex((e) => e.getId() === id);
    const before = readTo ? api.events.findIndex((e) => e.getId() === readTo.id) : -1;
    if (now > before && (before >= 0 || api.events[now]!.getTs() > (readTo?.ts ?? 0))) setReadTo({ id, ts: api.events[now]!.getTs() });
    if (id === lastSent.current) return;
    let ev = room.findEventById(id) ?? null;
    if (!ev || ev.isSending()) return;
    const thread = threadId ? room.getThread(threadId) : null;
    if (thread) {
      sawStrays(room, thread, ev);
      ev = lastThreaded(thread, ev);
    }
    const settle = () => onceUpToDate(() => void settleStrays(client, room, localUnread(room, me)).catch(() => undefined));
    if (!ev) return void settle();
    id = ev.getId()!;
    if (id === lastSent.current) return void settle();
    const scope = threadId ? thread : room;
    const upTo = scope?.getEventReadUpTo(me);
    // The SDK treats old threads as read while the server still counts them, so at the end trust the count.
    const counted = threadId ? threadUnread(room, threadId) : room.getRoomUnreadNotificationCount();
    const atEnd = -s.scrollTop < 30 && api.live;
    // The chat's receipt can be on a message in a thread that's newer than anything here. Never go back from it.
    if (!threadId && upTo && upTo !== id && readIndex(room, me, api.events) >= api.events.indexOf(ev)) return void settle();
    // Someone who has just joined, or written, has read up to there. The SDK doesn't tell the server, and after a time away nobody would know.
    const untold = !!scope && ev.getSender() === me && ownReceipt(scope, me, true)?.eventId !== id;
    if (upTo && !untold && !(atEnd && counted > 0)) {
      const order = room.compareEventOrdering(id, upTo);
      if (upTo === id || (order !== null && order <= 0)) return void settle();
    }
    lastSent.current = id;
    const type = getSettings().sendReadReceipts ? ReceiptType.Read : ReceiptType.ReadPrivate;
    void sendReceipt(client, room, ev, type).then(settle, () => (lastSent.current = null));
    if (!threadId) {
      const marker = id;
      onceUpToDate(() => void client.setRoomReadMarkers(room.roomId, marker).catch(() => undefined));
      if (room.getAccountData(EventType.MarkedUnread)?.getContent().unread) void client.setRoomAccountData(room.roomId, EventType.MarkedUnread, { unread: false }).catch(() => undefined);
    }
  });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onScroll = useEvent(() => {
    const s = scroller.current;
    if (!s) return;
    const fromBottom = -s.scrollTop;
    bottom.current.fromBottom = fromBottom;
    setAway(fromBottom > 300 || !api.live);
    if (s.scrollHeight - s.clientHeight - fromBottom < 1200) api.loadOlder();
    if (fromBottom < 800 && api.canLoadNewer) api.loadNewer();
    clearTimeout(timer.current);
    timer.current = setTimeout(markSeen, 250);
  });
  useEffect(() => {
    onScroll();
  }, [days, api.live, api.settled]);
  const locked = useLocked((s) => s.locked);
  const covered = useUi((s) => s.info.length);
  useEffect(() => {
    const t = setTimeout(markSeen, 400);
    return () => clearTimeout(t);
  }, [locked, covered]);
  useEffect(() => {
    window.addEventListener("focus", markSeen);
    document.addEventListener("visibilitychange", markSeen);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("focus", markSeen);
      document.removeEventListener("visibilitychange", markSeen);
    };
  }, []);

  const ctx = useMemo<MessageContext>(() => ({ ...base, jump: follow }), [base]);
  // Everything up to this event has been seen by someone else.
  const readMark = useMemo(() => {
    for (let i = api.events.length - 1; i >= 0; i--) {
      const ev = api.events[i]!;
      if (ev.getSender() === me && isMessageLike(ev) && !ev.isSending() && isReadByOthers(room, ev)) return i;
    }
    return -1;
  }, [api.tick, api.events.length, lastId]);
  const readIds = useMemo(() => new Set(api.events.slice(0, readMark + 1).map((e) => e.getId())), [readMark, lastId, api.events.length]);
  const unread = threadId ? threadUnread(room, threadId) : room.getRoomUnreadNotificationCount();
  const newInThreads = useChat(threadId ? null : room.roomId)?.threadUnread ?? 0;
  /** Straight to the thread if there's one with something new, else to the list of them. */
  const openUnreadThread = () => {
    const some = room.getThreads().filter((t) => !isQuiet(threadLevel(client, t.id)) && threadUnread(room, t.id) > 0);
    useUi.getState().pushInfo(some.length === 1 ? { type: "thread", roomId: room.roomId, threadId: some[0]!.id } : { type: "threads", roomId: room.roomId });
  };

  if (api.error) {
    return <div className="timeline-state"><p>{api.error}</p><Button variant="tinted" onClick={() => void api.focus(null)}>{tr`Try again`}</Button></div>;
  }
  const groupProps = { ctx, readIds, unseen, selection, highlight, isGroup: base.isGroup };
  return (
    <div className="timeline-wrap">
      <div className="timeline" ref={scroller} onScroll={onScroll} role="log" aria-label={tr`Messages`} tabIndex={-1}>
        <div className="timeline-fill"><div className="timeline-inner" ref={inner}>
          {api.loadingOlder && !api.loading && <div className="timeline-spinner"><Spinner size={22} /></div>}
          {api.loading && <div className="timeline-spinner"><Spinner /></div>}
          {!api.loading && !days.length && !uploads.length && <EmptyChat saved={base.isSaved} thread={!!threadId} />}
          {days.map((d) => (
            <section key={d.key} className="day">
              <button type="button" className="date-chip" title={tr`Jump to a date`} onClick={() => !threadId && openModal(<DateJump room={room} initial={d.ts} onPick={jump} />)}>{dayLabel(d.ts)}</button>
              {d.blocks.map((b) =>
                b.kind === "unread" ? <div key={b.key} className="unread-divider"><span>{tr`Unread messages`}</span></div>
                : b.kind === "service" ? <div key={b.key} className="service" data-id={b.ev.getId()} data-highlight={highlight === b.ev.getId() || undefined}><span>{b.text}</span></div>
                : <GroupView key={b.key} group={b.group} {...groupProps} />,
              )}
            </section>
          ))}
          {uploads.map((u) => !u.batch ? <UploadRow key={u.id} upload={u} /> : uploads.find((x) => x.batch === u.batch) === u && <GalleryUploadRow key={u.batch} uploads={uploads.filter((x) => x.batch === u.batch)} />)}
        </div></div>
      </div>
      <div className="timeline-tools">
      {!peek && pullForNext && <NextUnread scroller={scroller} here={{ roomId: room.roomId, threadId }} atEnd={() => api.live && !api.loading} seen={markSeen} />}
      {newInThreads > 0 && (
        <button type="button" className="to-bottom to-thread" data-raised={away || undefined} aria-label={tr`${plural(newInThreads, "unread reply", "unread replies")} in threads`} onClick={openUnreadThread}>
          <Icon name="threads" size={22} /><span className="badge">{compactCount(newInThreads)}</span>
        </button>
      )}
      {mentions.ids.length > 0 && (
        <button type="button" className="to-bottom to-mention" style={{ "--up": Number(away) + Number(newInThreads > 0) } as React.CSSProperties} aria-label={tr`Go to ${plural(mentions.ids.length, "new mention")}`} onClick={() => jump(mentions.ids[0]!)}>
          <Icon name="at" size={22} /><span className="badge">{compactCount(mentions.ids.length)}</span>
        </button>
      )}
      {away && (
        <button type="button" className="to-bottom" aria-label={unread ? tr`Go to newest messages, ${unread} unread` : tr`Go to newest messages`} onClick={goDown}>
          <Icon name="down" size={26} />
          {unread > 0 && <span className="badge">{compactCount(unread)}</span>}
        </button>
      )}
      </div>
    </div>
  );
}

/** Where reading stopped, if others have written since. After a long time away that's a message this device doesn't have. */
function readPlace(room: Room, me: string): ReadPlace | null {
  const events = room.getLiveTimeline().getEvents();
  const i = readIndex(room, me, events);
  if (!events.slice(i + 1).some((e) => e.getSender() !== me && isMessageLike(e))) return null;
  if (i >= 0) return { id: events[i]!.getId()! };
  const receipt = ownReceipt(room, me, true);
  const marker = room.getAccountData(EventType.FullyRead)?.getContent().event_id as string | undefined;
  if (!receipt) {
    // Nothing was read here yet, so everything since joining is new. A new name is a membership event too, but not that one.
    const own = room.getMember(me)?.events.member;
    const joined = own?.getPrevContent().membership === KnownMembership.Join ? undefined : own?.getId();
    const from = marker ?? joined;
    return from ? { far: [() => inChatUpTo(room.roomId, from)] } : null;
  }
  return { far: [
    () => inChatUpTo(room.roomId, receipt.eventId),
    async () => (marker && marker !== receipt.eventId ? inChatUpTo(room.roomId, marker) : null),
    async () => inChatUpTo(room.roomId, (await getClient().timestampToEvent(room.roomId, receipt.data.ts, Direction.Backward)).event_id),
  ] };
}
/** This message, or the last one before it that's in the chat itself. A receipt may be on a reply in a thread. */
async function inChatUpTo(roomId: string, eventId: string): Promise<string | null> {
  const path = `/rooms/${encodeURIComponent(roomId)}/context/${encodeURIComponent(eventId)}`;
  const around = await getClient().http.authedRequest<IContextResponse>(Method.Get, path, { limit: "60" });
  return [around.event, ...(around.events_before ?? [])].find((e) => e && !e.content["m.relates_to"]?.rel_type)?.event_id ?? null;
}

function GroupView({ group, ctx, readIds, unseen, selection, highlight, isGroup }: { group: Group; ctx: MessageContext; readIds: Set<string | undefined>; unseen: Set<string>; selection: Set<string> | null; highlight: string | null; isGroup: boolean }) {
  const own = group.sender === ctx.me;
  const member = ctx.room.getMember(group.sender);
  return (
    <div className={`group ${own ? "own" : "other"}`} data-avatars={(isGroup && !own) || undefined}>
      {isGroup && !own && (
        <button type="button" className="group-avatar" aria-label={memberName(ctx.room, group.sender)} onClick={() => useUi.getState().pushInfo({ type: "user", userId: group.sender, roomId: ctx.room.roomId })}>
          <Avatar id={group.sender} name={memberName(ctx.room, group.sender)} mxc={member?.getMxcAvatarUrl()} size={36} />
        </button>
      )}
      <div className="group-items">
        {group.items.map((item) => {
          const id = item.ev.getId()!;
          const read = readIds.has(id);
          return (
            <div key={item.key} className="message-slot" data-unread={item.album.some((e) => unseen.has(e.getId()!)) || undefined} data-highlight={item.album.some((e: MatrixEvent) => e.getId() === highlight) || undefined}>
              <MessageRow item={item} ctx={ctx} read={read} selected={selection ? selection.has(id) : null} signature={messageSignature(item, ctx.room, read)} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Photos on their way as one message. Each can still be taken out. */
function GalleryUploadRow({ uploads }: { uploads: PendingUpload[] }) {
  const { caption } = uploads[0]!;
  const failed = uploads.find((u) => u.error);
  return (
    <div className="group own upload-row"><div className="group-items"><div className="message own" data-last>
      <div className="bubble-wrap"><div className="bubble" data-media data-tail style={{ width: 420 }}>
        <div className="album">
          {albumRows(uploads).map((row, r) => (
            <div key={r} className="album-row" style={{ height: albumRowHeight(row.length) }}>
              {row.map(({ id, attachment: a, progress }) => (
                <div key={id} className="media-tile" data-fill>
                  {a.as === "photo" || !a.previewUrl?.startsWith("blob:") ? <img src={a.previewUrl} alt="" /> : <video src={a.previewUrl} muted playsInline />}
                  <button type="button" className="media-overlay" aria-label={tr`Cancel upload`} onClick={() => cancelUpload(id)}><ProgressRing value={progress} /><Icon name="close" size={20} className="cancel" /></button>
                </div>
              ))}
            </div>
          ))}
        </div>
        {caption && <div className="caption">{caption}</div>}
        {failed && <button type="button" className="retry" onClick={() => retryUpload(failed.id)}><Icon name="refresh" size={14} />{tr`${failed.error}. Tap to retry`}</button>}
      </div></div>
    </div></div></div>
  );
}

function UploadRow({ upload: u }: { upload: PendingUpload }) {
  const a = u.attachment;
  const visual = a.previewUrl && (a.as === "photo" || a.as === "video" || a.as === "round");
  return (
    <div className="group own upload-row"><div className="group-items"><div className="message own" data-last>
      <div className="bubble-wrap"><div className="bubble" data-media={visual || undefined} data-tail>
        {visual ? (
          <div className="upload-media">
            {a.as === "photo" || !a.previewUrl!.startsWith("blob:") ? <img src={a.previewUrl} alt="" /> : <video src={a.previewUrl} muted playsInline />}
            <button type="button" className="media-overlay" aria-label={tr`Cancel upload`} onClick={() => cancelUpload(u.id)}><ProgressRing value={u.progress} /><Icon name="close" size={20} className="cancel" /></button>
          </div>
        ) : (
          <div className="file">
            <button type="button" className="file-icon" aria-label={tr`Cancel upload`} onClick={() => cancelUpload(u.id)}><ProgressRing value={u.progress} size={42} /><Icon name="close" size={16} className="cancel" /></button>
            <span className="file-main"><span className="file-name">{a.as === "voice" ? tr`Voice message` : a.file.name}</span><span className="file-size">{a.file.size ? tr`${Math.round(u.progress * 100)}% of ${fileSize(a.file.size)}` : tr`Getting it ready…`}</span></span>
          </div>
        )}
        {u.caption && <div className="caption">{u.caption}</div>}
        {u.error && <button type="button" className="retry" onClick={() => retryUpload(u.id)}><Icon name="refresh" size={14} />{tr`${u.error}. Tap to retry`}</button>}
      </div></div>
    </div></div></div>
  );
}

function EmptyChat({ saved, thread }: { saved: boolean; thread: boolean }) {
  return (
    <div className="empty-chat">
      {saved ? (
        <><Icon name="bookmark" size={40} stroke={1.5} /><h3>{tr`Your cloud storage`}</h3><ul><li>{tr`Forward messages here to save them`}</li><li>{tr`Send photos and files to keep them`}</li><li>{tr`Reach this chat from any device`}</li></ul></>
      ) : (
        <><span className="emoji">👋</span><h3>{thread ? tr`No replies yet` : tr`No messages here yet`}</h3><p>{thread ? tr`Start the thread with a reply.` : tr`Send a message to say hello.`}</p></>
      )}
    </div>
  );
}
