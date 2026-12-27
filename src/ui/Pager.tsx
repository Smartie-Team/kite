/**
 * Pages next to each other that a finger moves between, such as folders, or the tabs of a profile. Pagers can lie inside one
 * another: past its first and last page, the inner one leaves the finger to the outer one. So the last folder is followed by
 * the next section.
 *
 * Who gets the finger, and which page it ends on, follows Telegram for iOS (GNU GPL v2 or later,
 * https://github.com/TelegramMessenger/Telegram-iOS): ChatListControllerNode.swift, TabBarController.swift and
 * PeerInfoPaneContainerNode.swift. How the row of tabs scrolls along is from HorizontalTabsComponent.swift.
 */
import { follow, unfollow } from "./follow";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { isTouch } from "@/platform";
import { freezeScroll, keepsSideways, landsOnNext, sideways, speed, type Sample } from "./gestures";
import { useEvent } from "./hooks";
import { carriedVelocity, Spring } from "./spring";
import { useUi } from "./store";

/** For an outer pager that has to pass a finger on, see `lent`. */
interface Hands { start(e: TouchEvent, target: Element): void; move(e: TouchEvent): void; end(e: TouchEvent): void }
const hands = new WeakMap<Element, Hands>();
/** Movements that something already follows. The elements around it see the same event afterwards, and leave it alone. */
const claimed = new WeakSet<Event>();
export const claim = (e: Event): void => void claimed.add(e);
export const isClaimed = (e: Event): boolean => claimed.has(e);

interface Props<T extends string> {
  ids: readonly T[];
  current: T;
  onChange: (id: T) => void;
  page: (id: T) => ReactNode;
  /** Pages that were opened stay, so they are where they were left. */
  keep?: boolean;
  /** Once the neighbours are drawn, the rest follows, for a few pages that everyone opens. */
  all?: boolean;
  /** Whether a finger that finds no page on its side may move what's around the pager. */
  yields?: boolean;
  /** The pages scroll together with what's above them, instead of each on its own. */
  flow?: boolean;
  /** The buttons for the same pages. Their mark follows the finger. */
  strip?: RefObject<HTMLElement | null>;
  className?: string;
  pageClass?: string;
}
interface Motion { from: HTMLElement; to: HTMLElement; ids: [string, string]; side: 1 | -1; width: number; x: number; top: number; landed: boolean; mark: MarkPath | null }

export function Pager<T extends string>(props: Props<T>) {
  const { ids, current, page, flow, className = "", pageClass = "" } = props;
  const keep = props.keep && isTouch;
  const root = useRef<HTMLDivElement>(null);
  /** The page that comes in, or the one that's leaving. */
  const [beside, setBeside] = useState<T | null>(null);
  const [opened, setOpened] = useState<readonly T[]>([]);
  if (keep && [current, beside].some((id) => id && !opened.includes(id))) setOpened([...new Set([...opened, current, ...(beside ? [beside] : [])])]);
  const now = useRef(props);
  now.current = props;
  const motion = useRef<Motion | null>(null);
  /**
   * Lies on the page that's on its way out, so a finger there touches nothing in it. `inert` would do the same, but it goes
   * down to every element of the page, and with 150 chats that took four frames.
   */
  const shield = useRef<HTMLElement>(null);
  const stop = useRef(() => undefined as void);

  const place = (m: Motion, x: number) => {
    m.x = x;
    follow(m.from, `translate3d(${x}px, 0, 0)`);
    follow(m.to, `translate3d(${x + m.side * m.width}px, 0, 0)`);
    if (m.mark) moveMark(m.mark, Math.min(1, Math.abs(x) / m.width));
  };
  /** Ends any movement where it is. */
  const settle = useEvent(() => {
    stop.current();
    const m = motion.current;
    if (!m) return;
    motion.current = null;
    unfollow(m.from, m.to);
    // It stays where it is, because a finger that's on it would be lost with it.
    if (shield.current) shield.current.style.pointerEvents = "none";
    // React hides the page that left a frame later. Until then it stays beside, or both would be drawn on top of each other.
    const [stays, leaves] = m.landed ? [m.to, m.from] : [m.from, m.to];
    leaves.style.transform = `translate3d(${(m.landed ? -m.side : m.side) * m.width}px, 0, 0)`;
    stays.style.transform = stays.style.top = "";
    delete now.current.strip?.current?.dataset.moving;
    const tab = m.mark?.el.querySelector<HTMLElement>(":scope > [aria-selected=true]");
    if (tab && !m.landed) put(m.mark!.mark, tab.offsetLeft, tab.offsetWidth);
    setBeside(null);
  });
  // A tap on a tab goes there at once, whatever a finger was doing.
  useLayoutEffect(() => {
    const m = motion.current;
    if (m && current !== m.ids[m.landed ? 1 : 0]) settle();
    // The page may still lie where an earlier movement left it.
    const el = [...root.current!.children].find((c) => (c as HTMLElement).dataset.page === current) as HTMLElement;
    if (!motion.current) el.style.transform = el.style.top = "";
  }, [current]);

  // The pages next to this one are drawn while nobody waits, not when a finger pulls the first one in.
  useEffect(() => {
    if (!keep) return;
    const i = ids.indexOf(current);
    const next = [ids[i + 1], ids[i - 1], ...(props.all ? ids : [])].find((id) => id && !opened.includes(id));
    if (!next) return;
    // One at a time, so nothing has to wait for all of them.
    const timer = setTimeout(() => setOpened((o) => [...o, next]), 500);
    return () => clearTimeout(timer);
  }, [keep, current, opened, ids.join()]);

  useEffect(() => {
    const el = root.current;
    if (!el || !isTouch) return;
    let drag: { x: number; y: number; on: boolean; samples: Sample[]; target: Element; late: boolean } | null = null;
    let thaw = () => undefined as void;
    const next = (side: 1 | -1): T | undefined => {
      const { ids, current } = now.current;
      const i = ids.indexOf(current);
      return i < 0 ? undefined : ids[i + side];
    };
    const find = (id: string) => [...el.children].find((c) => (c as HTMLElement).dataset.page === id) as HTMLElement;
    const begin = (side: 1 | -1): Motion => {
      const { current, flow, strip } = now.current;
      const id = next(side)!;
      flushSync(() => setBeside(id));
      const m: Motion = { from: find(current), to: find(id), ids: [current, id], side, width: el.offsetWidth, x: 0, top: 0, landed: false, mark: markPath(strip?.current, now.current.ids.indexOf(current), now.current.ids.indexOf(id as T)) };
      // It may still lie where it left, on the other side.
      m.to.style.transform = "";
      if (flow) {
        // The page that comes in shows its beginning, however far down the other one is.
        m.top = Math.max(0, (strip?.current?.getBoundingClientRect().bottom ?? 0) - el.getBoundingClientRect().top);
        m.to.style.top = `${m.top}px`;
      }
      if (strip?.current) strip.current.dataset.moving = "";
      return (motion.current = m);
    };
    /**
     * Someone in a hurry touches the page that's still on its way out. The finger means the page that comes in, so the pagers
     * in there get it first. Without this, two quick swipes skip the second half of a section.
     */
    let lent: Hands[] = [];
    const onStart = (e: TouchEvent, given?: Element) => {
      const late = !!motion.current;
      settle();
      const t = e.touches[0]!;
      let target = given ?? (e.target as Element);
      lent = [];
      const real = late && !given ? document.elementFromPoint(t.clientX, t.clientY) : null;
      if (real && real !== target && el.contains(real)) {
        for (let p = real.closest(".swipe-pages"); p && p !== el; p = p.parentElement!.closest(".swipe-pages")) {
          const inner = hands.get(p);
          if (inner && !p.contains(target)) lent.push(inner);
        }
        target = real;
        lent.forEach((h) => h.start(e, real));
      }
      // An open row closes first. Tabs scroll by themselves.
      const busy = e.touches.length !== 1 || !!target.closest("[data-still], [role=tablist], .tab-bar") || !!document.querySelector(".swipe-row[data-side]");
      drag = busy ? null : { x: t.clientX, y: t.clientY, on: false, samples: [], target, late: !!real };
    };
    const onMove = (e: TouchEvent) => {
      lent.forEach((h) => h.move(e));
      if (!drag) return;
      const t = e.touches[0]!;
      if (!drag.on) {
        if (isClaimed(e) || useUi.getState().menu) return void (drag = null);
        const dx = t.clientX - drag.x;
        const intent = sideways(dx, t.clientY - drag.y);
        if (intent === null) return;
        const side = dx < 0 ? 1 : -1;
        if (!intent || keepsSideways(drag.target, el, dx < 0 ? "left" : "right")) return void (drag = null);
        if (!next(side)) {
          if (now.current.yields === false) claim(e);
          return void (drag = null);
        }
        drag.on = true;
        drag.x = t.clientX;
        thaw = freezeScroll(drag.target);
        document.documentElement.dataset.swiping = "";
        (document.activeElement as HTMLElement | null)?.blur();
        begin(side);
      }
      claim(e);
      drag.samples.push({ x: t.clientX, t: e.timeStamp });
      let x = t.clientX - drag.x;
      const side = x < 0 ? 1 : -1;
      if (x && side !== motion.current?.side) {
        // Back past where it started, and on to the page on the other side.
        if (next(side)) (settle(), begin(side));
        else x = 0;
      }
      if (motion.current) place(motion.current, x);
    };
    const onEnd = (e: TouchEvent) => {
      lent.forEach((h) => h.end(e));
      lent = [];
      const d = drag;
      drag = null;
      // A tap meant what's there now, too.
      if (d?.late && !d.on && e.type === "touchend") d.target.closest<HTMLElement>("button, a")?.click();
      if (!d?.on) return;
      thaw();
      delete document.documentElement.dataset.swiping;
      e.preventDefault(); // No click after this.
      const m = motion.current;
      if (!m) return;
      unfollow(m.from, m.to);
      const v = e.type === "touchcancel" ? 0 : speed(d.samples, e.timeStamp) * 1000;
      const land = e.type !== "touchcancel" && landsOnNext(m.x, v, m.width);
      // From here the mark finds its place by itself.
      delete now.current.strip?.current?.dataset.moving;
      if (land) {
        m.landed = true;
        shield.current ??= Object.assign(document.createElement("i"), { className: "swipe-shield" });
        shield.current.style.pointerEvents = "";
        m.from.append(shield.current);
        flushSync(() => (setBeside(m.ids[0] as T), now.current.onChange(m.ids[1] as T)));
        if (motion.current !== m) return;
        if (m.top) {
          // The new page takes its place at the top, and the list goes back up with it, so nothing moves on screen.
          const list = scrollerOf(el);
          m.to.style.top = "";
          m.from.style.top = `${-m.top}px`;
          if (list) (el.style.minHeight = `${list.clientHeight}px`), (list.scrollTop -= m.top);
        }
      }
      if (!land && m.mark) moveMark(m.mark, 0);
      const target = land ? -m.side * m.width : 0;
      if (document.documentElement.hasAttribute("data-reduce-motion")) return settle();
      const spring = new Spring(m.x, 0.4, 1, target);
      spring.velocity = carriedVelocity(v, m.x, target);
      // Worked out beforehand and handed over, so it goes on smoothly whatever this page is busy with.
      const path = [m.x];
      while (path.length < 240 && (Math.abs(spring.value - target) > 0.5 || Math.abs(spring.velocity) > 20)) (spring.advance(1 / 120), path.push(spring.value));
      path[path.length - 1] = target;
      const fly = (page: HTMLElement, offset: number) => page.animate({ transform: path.map((x) => `translate3d(${x + offset}px, 0, 0)`) }, { duration: ((path.length - 1) * 1000) / 120, fill: "forwards" });
      const flights = [fly(m.from, 0), fly(m.to, m.side * m.width)];
      stop.current = () => flights.forEach((f) => ((f.onfinish = null), f.cancel()));
      flights[0]!.onfinish = settle;
    };
    hands.set(el, { start: onStart, move: onMove, end: onEnd });
    const start = (e: TouchEvent) => onStart(e);
    // Passive, as every listener for moves: otherwise iOS waits for JavaScript before each scroll.
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: true });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      stop.current();
      thaw();
      if (drag?.on) delete document.documentElement.dataset.swiping;
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, []);

  const shown = ids.filter((id) => id === current || id === beside || (keep && opened.includes(id)));
  // The archive is no longer among the folders once a finger has left it, but it still has to move away.
  for (const id of [current, beside]) if (id && !shown.includes(id)) shown.push(id);
  return (
    <div ref={root} className={`swipe-pages ${className}`} data-flow={flow || undefined}>
      {shown.map((id) => <div key={id} data-page={id} className={`swipe-page ${pageClass}`} data-away={id !== current || undefined} data-beside={id === beside || undefined}>{page(id)}</div>)}
    </div>
  );
}
const scrollerOf = (el: HTMLElement): HTMLElement | null => {
  for (let s = el.parentElement; s; s = s.parentElement) if (/auto|scroll|hidden/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight) return s;
  return null;
};

/* ---------- the mark behind the selected tab ---------- */

const markOf = (strip: HTMLElement) => strip.querySelector<HTMLElement>(":scope > .tab-mark");
const put = (mark: HTMLElement, left: number, width: number) => {
  mark.style.width = `${width}px`;
  mark.style.transform = `translate3d(${left}px, 0, 0)`;
};
/** Measured once per movement. Asking for sizes while things move makes the browser lay out the page for every frame. */
interface MarkPath extends Strip { el: HTMLElement; mark: HTMLElement; from: [number, number]; to: [number, number] }
function markPath(el: HTMLElement | null | undefined, from: number, to: number): MarkPath | null {
  const mark = el && markOf(el);
  if (!mark) return null;
  const tabs = el.querySelectorAll<HTMLElement>(":scope > [role=tab]");
  const [a, b] = [tabs[from], tabs[to]];
  return a && b ? { ...sizeOf(el), el, mark, from: [a.offsetLeft, a.offsetWidth], to: [b.offsetLeft, b.offsetWidth] } : null;
}
function moveMark(p: MarkPath, part: number): void {
  const [left, width] = [p.from[0] + (p.to[0] - p.from[0]) * part, p.from[1] + (p.to[1] - p.from[1]) * part];
  put(p.mark, left, width);
  const x = scrollFor(p, left, width);
  if (x !== p.scrollLeft) p.el.scrollLeft = p.scrollLeft = x;
}
type Strip = Pick<HTMLElement, "clientWidth" | "scrollWidth"> & { scrollLeft: number };
const sizeOf = ({ clientWidth, scrollWidth, scrollLeft }: HTMLElement): Strip => ({ clientWidth, scrollWidth, scrollLeft });
/** Where a row of tabs has to be scrolled to, so that the mark is in view with a piece of the tabs next to it. */
const AHEAD = 100;
function scrollFor(strip: Strip, left: number, width: number): number {
  const view = strip.clientWidth;
  let x = strip.scrollLeft;
  if (x + view - AHEAD < left + width) x = left + width - view + AHEAD;
  if (x > left - AHEAD) x = left - AHEAD;
  return Math.max(0, Math.min(strip.scrollWidth - view, x));
}
/** Goes into a row of tabs. It slides to the selected one, and follows the finger while a pager moves. */
export function TabMark() {
  const ref = useRef<HTMLElement>(null);
  const seen = useRef<HTMLElement>(null);
  const tabs = useRef(0);
  const update = (resized = false) => {
    const mark = ref.current;
    const strip = mark?.parentElement;
    const tab = strip?.querySelector<HTMLElement>(":scope > [aria-selected=true]");
    if (!mark || !tab || strip!.hasAttribute("data-moving")) return;
    // Measuring makes the browser lay the page out on the spot, and this runs after every drawing.
    const count = strip!.childElementCount;
    if (!resized && mark.dataset.placed !== undefined && seen.current === tab && tabs.current === count) return;
    tabs.current = count;
    put(mark, tab.offsetLeft, tab.offsetWidth);
    // Only the row itself. scrollIntoView goes on to everything around it, and moved the whole screen aside.
    if (tab.offsetWidth && seen.current !== tab) {
      strip!.scrollTo({ left: scrollFor(strip!, tab.offsetLeft, tab.offsetWidth), behavior: seen.current ? "smooth" : "instant" });
      seen.current = tab;
    }
    // The first time it's simply there.
    if (tab.offsetWidth && !mark.dataset.placed) requestAnimationFrame(() => (mark.dataset.placed = ""));
  };
  useLayoutEffect(() => update());
  useEffect(() => {
    const o = new ResizeObserver(() => update(true));
    const strip = ref.current!.parentElement!;
    [strip, ...strip.querySelectorAll("[role=tab]")].forEach((el) => o.observe(el));
    return () => o.disconnect();
  }, []);
  return <i ref={ref} className="tab-mark" aria-hidden />;
}
