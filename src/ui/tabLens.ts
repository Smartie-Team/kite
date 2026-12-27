/**
 * The mark in the bar at the bottom. It goes to a tab as soon as a finger touches it and then follows the finger along the
 * bar. Letting go opens the tab under it.
 *
 * After Telegram for iOS (GNU GPL v2 or later, https://github.com/TelegramMessenger/Telegram-iOS): onTabSelectionGesture in
 * TabBarComponent.swift.
 */
import { useEffect, type RefObject } from "react";
import { haptic, isTouch } from "@/platform";
import { useEvent } from "./hooks";
import { useUi } from "./store";

/** How far above or below the bar a finger may be and still mean it. */
const AWAY = 60;

export function useTabLens(ref: RefObject<HTMLElement | null>, onPick: (index: number) => void): void {
  const pick = useEvent(onPick);
  useEffect(() => {
    const bar = ref.current;
    if (!bar || !isTouch) return;
    let press: { x: number; from: number; over: number; moved: boolean } | null = null;
    const tabs = () => [...bar.querySelectorAll<HTMLElement>(":scope > button")];
    const over = (i: number) => tabs().forEach((t, n) => t.toggleAttribute("data-over", n === i));
    const drop = () => {
      press = null;
      delete bar.dataset.lifted;
      bar.style.removeProperty("--drag");
      over(-1);
    };
    const onStart = (e: TouchEvent) => {
      drop();
      const from = tabs().findIndex((t) => t.contains(e.target as Node));
      if (from < 0 || e.touches.length !== 1) return;
      press = { x: e.touches[0]!.clientX, from, over: from, moved: false };
      bar.dataset.lifted = "";
      bar.style.setProperty("--drag", String(from));
      over(from);
    };
    const onMove = (e: TouchEvent) => {
      if (!press) return;
      const t = e.touches[0]!;
      const box = bar.getBoundingClientRect();
      // Holding a tab opened its menu, or the finger left the bar.
      if (useUi.getState().menu || t.clientY < box.top - AWAY || t.clientY > box.bottom + AWAY) return drop();
      const all = tabs();
      const dx = t.clientX - press.x;
      if (!press.moved && Math.abs(dx) < 4) return;
      if (!press.moved) (press.moved = true), (bar.dataset.lifted = "drag");
      bar.style.setProperty("--drag", String(Math.min(all.length - 1, Math.max(0, press.from + dx / all[0]!.offsetWidth))));
      const now = all.findIndex((b) => t.clientX < b.getBoundingClientRect().right);
      const next = now < 0 ? all.length - 1 : now;
      if (next === press.over) return;
      press.over = next;
      over(next);
      haptic("selection");
    };
    const onEnd = (e: TouchEvent) => {
      const p = press;
      const held = !!useUi.getState().menu;
      if (p && !held) {
        e.preventDefault(); // The click would do it once more.
        pick(p.over);
      }
      drop();
    };
    bar.addEventListener("touchstart", onStart, { passive: true });
    bar.addEventListener("touchmove", onMove, { passive: true });
    bar.addEventListener("touchend", onEnd);
    bar.addEventListener("touchcancel", drop);
    return () => {
      bar.removeEventListener("touchstart", onStart);
      bar.removeEventListener("touchmove", onMove);
      bar.removeEventListener("touchend", onEnd);
      bar.removeEventListener("touchcancel", drop);
    };
  }, []);
}
