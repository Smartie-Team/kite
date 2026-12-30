import { useEffect, type RefObject } from "react";
import { follow } from "./follow";
import { speed, stretch, type Sample } from "./gestures";

/** Drag a sheet down to close it. It follows the finger, and goes back if it wasn't meant. */
export function useSheetDrag(ref: RefObject<HTMLElement | null>, close: () => void, on = true): void {
  useEffect(() => {
    if (!on) return;
    const el = ref.current!;
    let start: { x: number; y: number; scroller: Element | null } | null = null;
    let from: number | null = null;
    let samples: Sample[] = [];
    const down = (e: TouchEvent) => {
      const t = e.touches[0]!;
      const target = e.target as Element;
      from = null;
      start = e.touches.length > 1 || target.closest(".map, [role=slider], input[type=range], textarea") ? null : { x: t.clientX, y: t.clientY, scroller: scrollerOf(target, el) };
    };
    const move = (e: TouchEvent) => {
      if (!start) return;
      const { clientX: x, clientY: y } = e.touches[0]!;
      if (from === null) {
        const dy = y - start.y;
        if (Math.hypot(x - start.x, dy) < 8) return;
        // Up, sideways, or a list that can still scroll: that isn't for the sheet.
        if (dy <= Math.abs(x - start.x) || (start.scroller && start.scroller.scrollTop > 0)) return void (start = null);
        from = y;
        samples = [];
        if (el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
        el.style.transition = "none";
      }
      e.preventDefault();
      samples.push({ x: y, t: e.timeStamp });
      const dy = y - from;
      follow(el, `translateY(${dy < 0 ? -stretch(-dy, 0, 12) : dy}px)`);
    };
    const up = (e: TouchEvent) => {
      if (from === null) return void (start = null);
      const dy = (samples.at(-1)?.x ?? from) - from;
      const v = speed(samples, e.timeStamp);
      start = from = null;
      el.style.transition = "none";
      if (e.type === "touchend" && v > -0.1 && dy + v * 180 > el.clientHeight * 0.35) return close();
      el.style.transition = `transform 0.3s var(--ease)`;
      el.style.transform = "";
    };
    el.addEventListener("touchstart", down, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", up);
    el.addEventListener("touchcancel", up);
    return () => {
      el.removeEventListener("touchstart", down);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", up);
      el.removeEventListener("touchcancel", up);
    };
  }, []);
}
/** The list a finger on `target` would scroll. */
export function scrollerOf(target: Element, root: Element): Element | null {
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  return null;
}
