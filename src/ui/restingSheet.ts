import { useEffect, useRef, type RefObject } from "react";
import { speed, type Sample } from "./gestures";
import { useEvent } from "./hooks";
import { scrollerOf } from "./sheetDrag";

export interface Resting {
  /** Goes to its full height, for example when the keyboard opens. */
  expand(): void;
}

/**
 * A sheet that opens at three quarters of the screen. Dragging it up makes it tall and then scrolls its list, all in one
 * movement. Dragging down goes back, and then closes. The numbers are from Telegram's AttachmentContainer.
 * What is marked `data-dock` stays at the bottom of the screen meanwhile. `mayClose` can refuse, and the sheet goes back.
 */
export function useRestingSheet(ref: RefObject<HTMLElement | null>, close: () => void, mayClose: () => boolean): Resting {
  const shut = useEvent(close);
  const allowed = useEvent(mayClose);
  const self = useRef<Resting>({ expand: () => undefined });
  useEffect(() => {
    const el = ref.current!;
    const room = () => (innerWidth > innerHeight ? 0 : Math.max(0, Math.floor(innerHeight * 0.2488 - el.offsetTop)));
    let rest = room();
    let tall = rest === 0;
    let at = tall ? 0 : rest;
    let coast = 0;
    const place = (y: number, animate: boolean) => {
      at = y;
      const dock = el.querySelector<HTMLElement>("[data-dock]");
      for (const [e, to] of [[el, y], [dock, -Math.min(y, rest)]] as const) {
        if (!e) continue;
        e.style.transition = animate ? "translate 0.42s cubic-bezier(0.22, 0.9, 0.3, 1)" : "none";
        e.style.translate = `0 ${to}px`;
      }
    };
    const settle = (up: boolean, animate = true) => {
      tall = up || rest === 0;
      // While it rests, every drag moves the sheet, so the list mustn't scroll by itself.
      el.toggleAttribute("data-resting", !tall);
      place(tall ? 0 : rest, animate);
    };
    settle(tall, false);
    self.current = { expand: () => settle(true) };

    let start: { x: number; y: number; from: number; scroller: Element | null } | null = null;
    let ours = false;
    let samples: Sample[] = [];
    const stopCoasting = () => cancelAnimationFrame(coast);
    const down = (e: TouchEvent) => {
      stopCoasting();
      const t = e.touches[0]!;
      const target = e.target as Element;
      ours = false;
      start = e.touches.length > 1 || target.closest(".map, [role=slider], textarea, [data-own-drag]") ? null : { x: t.clientX, y: t.clientY, from: at, scroller: scrollerOf(target, el) ?? el.querySelector("[data-list]") };
    };
    const move = (e: TouchEvent) => {
      if (!start) return;
      const { clientX: x, clientY: y } = e.touches[0]!;
      if (!ours) {
        const [dx, dy] = [x - start.x, y - start.y];
        if (Math.hypot(dx, dy) < 6) return;
        if (Math.abs(dx) >= Math.abs(dy) || (tall && (dy < 0 || (start.scroller?.scrollTop ?? 0) > 0))) return void (start = null);
        ours = true;
        start.y = y;
        samples = [];
        if (el.contains(document.activeElement) && dy > 0) (document.activeElement as HTMLElement).blur();
      }
      e.preventDefault();
      samples.push({ x: y, t: e.timeStamp });
      const to = start.from + y - start.y;
      place(Math.max(0, to), false);
      if (start.scroller) start.scroller.scrollTop = Math.max(0, -to);
    };
    const up = (e: TouchEvent) => {
      if (!start || !ours) return void (start = null);
      const { scroller, from } = start;
      const wasTall = from === 0;
      const v = e.type === "touchend" ? speed(samples, e.timeStamp) : 0;
      start = null;
      if (at > rest + 60 || (at > rest && v > 0.3) || (wasTall && v > 1.8)) {
        if (allowed()) return shut();
        return settle(false);
      }
      if (at === 0 && scroller && scroller.scrollTop > 0) {
        settle(true, false);
        // The list goes on by itself, as it does after any flick.
        let [speedNow, last] = [-v, e.timeStamp];
        const step = (now: number) => {
          const ms = Math.max(0, now - last);
          last = now;
          scroller.scrollTop += speedNow * ms;
          speedNow *= 0.998 ** ms;
          if (Math.abs(speedNow) > 0.02) coast = requestAnimationFrame(step);
        };
        if (speedNow > 0) coast = requestAnimationFrame(step);
        return;
      }
      settle(wasTall ? !(v > 0.3 || at > rest / 2) : v < -0.3 || at < rest / 2);
    };
    const turned = () => {
      rest = room();
      settle(tall, false);
    };
    el.addEventListener("touchstart", down, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", up);
    el.addEventListener("touchcancel", up);
    window.addEventListener("resize", turned);
    return () => {
      stopCoasting();
      el.removeEventListener("touchstart", down);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", up);
      el.removeEventListener("touchcancel", up);
      window.removeEventListener("resize", turned);
    };
  }, []);
  return self.current;
}
