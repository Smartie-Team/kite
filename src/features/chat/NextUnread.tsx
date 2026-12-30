import { tr } from "@/i18n";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { getClient } from "@/matrix/client";
import { summarize } from "@/matrix/events";
import { nextUnread, type NextPlace, type Place } from "@/matrix/inbox";
import { useChats } from "@/matrix/rooms";
import { threadsNow } from "@/matrix/threads";
import { haptic, isTouch } from "@/platform";
import { keyboardOpen } from "@/platform/keyboard";
import { useEvent } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { Avatar } from "@/ui/kit";
import { useUi } from "@/ui/store";
import { compactCount } from "@/ui/time";
import { openNext } from "./navigate";

/**
 * Pulling on past the newest message opens the next thing to read, as Telegram does with channels. The idea and the feel are
 * Telegram's (ChatHistoryListNode.swift), the code isn't: nothing happens over the first bit, then a ring fills up, and only
 * letting go with a full ring moves on. The messages make room for the hint, so it never covers one.
 */
const QUIET = 22;
const FULL = 150;
const RING = 2 * Math.PI * 21;
/** The room is there before the ring is full. */
const ROOM_AT = 0.6;
/** Between the hint and what's above and below it, see .next-unread. */
const GAPS = 16;
const BACK_MS = 220;

/** Moves the messages up, inside the list, so that they still end at the header. */
function lift(list: HTMLElement | null, by: number, ms = 0): void {
  const all = list?.querySelector<HTMLElement>(".timeline-fill");
  if (all) Object.assign(all.style, { transition: ms ? `translate ${ms}ms var(--ease)` : "", translate: by ? `0 ${-by}px` : "" });
}

interface Props {
  scroller: RefObject<HTMLElement | null>;
  here: Place;
  /** The newest messages are loaded. */
  atEnd: () => boolean;
  /** Marks what's on the screen as read, without the usual wait. */
  seen: () => void;
}
export function NextUnread({ scroller, here, atEnd, seen }: Props) {
  /** Undefined while nobody pulls, null when there's nothing left. */
  const [next, setNext] = useState<NextPlace | null | undefined>();
  const [full, setFull] = useState(false);
  const pill = useRef<HTMLDivElement>(null);
  const ring = useRef<SVGCircleElement>(null);
  const progress = useRef(0);
  const height = useRef(0);
  const end = useEvent(atEnd);
  const go = useEvent((to: NextPlace) => (seen(), openNext(to)));
  const find = useEvent(() => nextUnread(useChats.getState().chats.values(), threadsNow(), here));
  const draw = () => {
    const p = progress.current;
    if (!pill.current) return;
    const open = Math.min(1, p / ROOM_AT);
    const room = (height.current ||= pill.current.offsetHeight) + GAPS;
    // An iPhone's own bounce has already moved the messages some of the way.
    lift(scroller.current, Math.max(0, room * open - Math.max(0, scroller.current?.scrollTop ?? 0)));
    // It grows in the middle of the gap, and only shows once it fits.
    Object.assign(pill.current.style, { opacity: String(Math.min(1, Math.max(0, open * 2.5 - 1.5))), transform: `translate3d(-50%, ${(1 - open) * room * 0.6}px, 0) scale(${0.7 + 0.3 * open})` });
    ring.current!.style.strokeDashoffset = String(RING * (1 - p));
  };
  // Its first picture, before the finger moves again.
  useLayoutEffect(() => ((height.current = 0), draw()), [next]);

  useEffect(() => {
    // The list itself comes and goes with loading errors, its frame stays.
    const el = scroller.current?.parentElement;
    if (!el || !isTouch) return;
    let from: { x: number; y: number; /** Where the finger was when the list came to its end. */ end: number | null } | null = null;
    let to: NextPlace | null | undefined;
    let gone: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      from = null;
      progress.current = 0;
      if (to === undefined) return;
      to = undefined;
      lift(scroller.current, 0, BACK_MS);
      pill.current?.animate({ opacity: 0 }, { duration: BACK_MS / 2, fill: "forwards" });
      gone = setTimeout(() => (setNext(undefined), setFull(false)), BACK_MS / 2);
    };
    const onStart = (e: TouchEvent) => {
      stop();
      const t = e.touches[0]!;
      if (e.touches.length === 1 && !keyboardOpen() && !useUi.getState().selection) from = { x: t.clientX, y: t.clientY, end: null };
    };
    const onMove = (e: TouchEvent) => {
      if (!from) return;
      const t = e.touches[0]!;
      const aside = to === undefined && Math.abs(t.clientX - from.x) > Math.max(10, Math.abs(t.clientY - from.y));
      if (aside || e.touches.length > 1 || useUi.getState().menu) return stop();
      // The list counts up from its end, and goes past it while it bounces.
      if ((scroller.current?.scrollTop ?? -9) < -1 || !end()) from.end = null;
      else if (from.end === null) from.end = to === undefined && scroller.current!.scrollTop === 0 && from.y > t.clientY && from.y - t.clientY < 30 ? from.y : t.clientY;
      const p = from.end === null ? 0 : Math.min(1, Math.max(0, (from.end - t.clientY - QUIET) / FULL));
      if (to === undefined) {
        if (!p) return;
        clearTimeout(gone);
        for (const a of pill.current?.getAnimations() ?? []) a.cancel();
        setFull(false);
        setNext((to = find()));
      }
      if (p >= 1 !== progress.current >= 1) {
        setFull(p >= 1);
        if (p >= 1) haptic(to ? "light" : "success");
      }
      progress.current = p;
      draw();
    };
    const onEnd = () => {
      const target = progress.current >= 1 ? to : null;
      stop();
      if (target) go(target);
    };
    el.addEventListener("touchstart", onStart as EventListener, { passive: true });
    el.addEventListener("touchmove", onMove as EventListener, { passive: true });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", stop);
    return () => {
      clearTimeout(gone);
      lift(scroller.current, 0);
      el.removeEventListener("touchstart", onStart as EventListener);
      el.removeEventListener("touchmove", onMove as EventListener);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", stop);
    };
  }, []);

  if (next === undefined) return null;
  const { chat, thread, count } = next ?? {};
  const room = next && getClient().getRoom(next.roomId);
  const title = thread && room ? thread.name || summarize(thread.root, room) : chat?.name;
  return (
    <div ref={pill} className="next-unread" data-full={full || undefined} role="status">
      <span className="next-ring">
        <svg width="46" height="46" aria-hidden><circle ref={ring} cx="23" cy="23" r="21" strokeDasharray={RING} strokeDashoffset={RING} /></svg>
        {chat ? <Avatar id={chat.peerId ?? chat.roomId} name={chat.name} mxc={chat.avatarMxc} size={36} /> : <i><Icon name="check" size={20} stroke={2.6} /></i>}
      </span>
      <span className="next-text">
        {chat ? <><b dir="auto">{title}</b><small>{full ? tr`Let go to open` : thread ? chat.name : tr`Next unread chat`}</small></> : <b>{tr`You've read everything`}</b>}
      </span>
      {!!count && <span className="badge">{compactCount(count)}</span>}
    </div>
  );
}
