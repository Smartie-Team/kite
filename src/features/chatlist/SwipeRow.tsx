import { follow, unfollow } from "@/ui/follow";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { haptic } from "@/platform";
import { edgeOf, freezeScroll, sideways, speed, type Sample } from "@/ui/gestures";
import { useEvent } from "@/ui/hooks";
import { Icon, type IconName } from "@/ui/Icon";
import { claim } from "@/ui/Pager";
import { RevealMotion } from "@/ui/revealMotion";
import { animate } from "@/ui/spring";

export interface SwipeAction {
  label: string;
  icon: IconName;
  tone: "accent" | "grey" | "orange" | "red" | "green";
  run: () => void;
}
const BUTTON = 50;
/** Only one row is open at a time. */
let openRow: { close(): void; el: Element } | null = null;

/** Swipe left or right, starting near the edge, to reveal buttons. A long swipe runs the outermost one. */
export function SwipeRow({ left, right, children }: { left: SwipeAction[]; right: SwipeAction[]; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const actions = useRef({ left, right });
  actions.current = { left, right };
  const api = useRef({ close: () => undefined as void });
  /** The buttons come with the first swipe. In a long list they were two thirds of everything the browser had to look after. */
  const [used, setUsed] = useState(false);
  const run = useEvent((a: SwipeAction) => (api.current.close(), a.run()));

  useEffect(() => {
    const el = ref.current!;
    const content = el.querySelector<HTMLElement>(".swipe-content")!;
    const surface = el.querySelector<HTMLElement>(".swipe-surface")!;
    let motion: RevealMotion | null = null;
    let side: "left" | "right" = "right";
    let buttons: HTMLElement[] = [];
    let faces: HTMLElement[] = [];
    let drag: { x: number; y: number; from: number; on: boolean; samples: Sample[] } | null = null;
    let running = false;
    let stop = () => undefined as void;
    let thaw = () => undefined as void;

    const draw = () => {
      if (!motion) return;
      const s = side === "left" ? 1 : -1;
      follow(content, `translate3d(${motion.body.value * s}px, 0, 0)`);
      surface.style.opacity = String(Math.min(1, Math.max(0, motion.surface.value)));
      motion.buttons().forEach((g, i) => {
        const b = buttons[i]!;
        const wide = i === 0 ? g.width : BUTTON;
        if (i === 0) b.style.width = `${wide}px`;
        b.style.opacity = String(Math.min(1, Math.max(0, motion!.opacities[i]!.value)));
        follow(b, `translate3d(${(g.center - wide / 2) * s}px, 0, 0) scale(${Math.max(0, motion!.scales[i]!.value)})`);
        // The icon crosses to the row's side once letting go would run it.
        if (i === 0) follow(faces[0]!, `translate3d(${(wide - BUTTON) * Math.min(1, Math.max(0, motion!.expansion.value)) * s}px, 0, 0)`);
      });
      if (motion.state !== "closed") return;
      delete el.dataset.side;
      unfollow(content, ...buttons, ...faces);
      content.style.transform = "";
      motion = null;
      if (openRow?.el === el) openRow = null;
    };
    const go = () => {
      if (motion && document.documentElement.hasAttribute("data-reduce-motion")) return motion.finish(), draw();
      draw();
      if (running) return;
      running = true;
      stop = animate((dt) => {
        motion?.advance(dt);
        draw();
        return (running = !!motion && !motion.atRest);
      });
    };
    const setUp = (to: "left" | "right") => {
      const list = actions.current[to];
      if (!list.length) return false;
      flushSync(() => setUsed(true));
      side = el.dataset.side = to;
      // Outermost first.
      buttons = [...el.querySelectorAll<HTMLElement>(`.swipe-actions.${to} button`)];
      if (to === "right") buttons.reverse();
      faces = buttons.map((b) => b.querySelector<HTMLElement>(".swipe-face")!);
      motion = new RevealMotion({ width: el.offsetWidth, button: BUTTON, count: list.length });
      return true;
    };
    const close = () => {
      if (!motion || motion.state === "closed") return;
      motion.settle(false);
      go();
    };
    api.current.close = close;

    const onStart = (e: TouchEvent) => {
      const t = e.touches[0]!;
      const box = el.getBoundingClientRect();
      const edge = edgeOf(box.width);
      // The middle of a closed row moves between folders and sections.
      const mine = !!motion || !el.closest(".swipe-pages") || t.clientX < box.left + edge || t.clientX > box.right - edge;
      drag = mine && e.touches.length === 1 && !(e.target as Element).closest(".swipe-actions") ? { x: t.clientX, y: t.clientY, from: 0, on: false, samples: [] } : null;
    };
    const onMove = (e: TouchEvent) => {
      if (!drag) return;
      const t = e.touches[0]!;
      const dx = t.clientX - drag.x;
      drag.samples.push({ x: t.clientX, t: e.timeStamp });
      if (!drag.on) {
        const intent = sideways(dx, t.clientY - drag.y);
        if (intent === false) return void (drag = null);
        if (!intent) return;
        if (!motion && !setUp(dx > 0 ? "left" : "right")) return void (drag = null);
        drag.on = true;
        drag.from = t.clientX;
        thaw = freezeScroll(e.target as Element);
        if (openRow && openRow.el !== el) openRow.close();
        openRow = { el, close };
        motion!.begin();
      }
      claim(e);
      const before = motion!.armed;
      motion!.change((t.clientX - drag.from) * (side === "left" ? 1 : -1));
      if (before !== motion!.armed) haptic("medium");
      go();
    };
    const onEnd = (e: TouchEvent) => {
      const d = drag;
      drag = null;
      thaw();
      if (!d?.on || !motion) return;
      const s = side === "left" ? 1 : -1;
      const first = side === "left" ? actions.current.left[0]! : actions.current.right.at(-1)!;
      const commit = motion.end(((d.samples.at(-1)?.x ?? d.from) - d.from) * s, speed(d.samples, e.timeStamp) * 1000 * s, e.type === "touchcancel");
      if (commit) run(first);
      go();
    };
    // Any touch elsewhere closes an open row, and does nothing else.
    let swallow = false;
    const onOutside = (e: TouchEvent) => {
      const inside = (e.target as Element).closest?.(".swipe-actions");
      swallow = !!motion && motion.state !== "dragging" && motion.body.target > 0 && !(inside && el.contains(inside));
      if (swallow && !el.contains(e.target as Node)) close();
    };
    // The click comes right after the finger lifts, or not at all if it was a drag.
    const onLift = () => void (swallow && setTimeout(() => (swallow = false), 350));
    const onClick = (e: MouseEvent) => {
      if (swallow) (e.preventDefault(), e.stopPropagation(), close());
      swallow = false;
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: true });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    document.addEventListener("touchstart", onOutside, { passive: true, capture: true });
    document.addEventListener("touchend", onLift, { passive: true, capture: true });
    document.addEventListener("click", onClick, true);
    return () => {
      stop();
      thaw();
      if (openRow?.el === el) openRow = null;
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
      document.removeEventListener("touchstart", onOutside, true);
      document.removeEventListener("touchend", onLift, true);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  // Keyed by place: "Mute" turns into "Unmute" while its button is still moving.
  const button = (a: SwipeAction, i: number) => (
    <button key={i} type="button" tabIndex={-1} data-tone={a.tone} onClick={() => run(a)}>
      <span className="swipe-face"><Icon name={a.icon} size={23} /><small>{a.label}</small></span>
    </button>
  );
  return (
    <div ref={ref} className="swipe-row">
      {used && <><div className="swipe-actions left">{left.map(button)}</div><div className="swipe-actions right">{right.map(button)}</div></>}
      <div className="swipe-content"><div className="swipe-surface" />{children}</div>
    </div>
  );
}
