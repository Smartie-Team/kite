import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type RefObject } from "react";
import { haptic, onReturn } from "@/platform";
import { useSettings } from "@/settings";

export type Layout = "compact" | "medium" | "wide";
/**
 * Telegram's rule: a phone on its side is wide but low, and stays with one screen at a time. Next to each other they need a
 * tablet or a computer, where a low window is the person's own choice. The styles have the same condition.
 */
const SPLIT = "(min-width: 720px) and (hover: hover), (min-width: 720px) and (min-height: 651px)";
export const layoutNow = (): Layout => (!matchMedia(SPLIT).matches ? "compact" : innerWidth < 1180 ? "medium" : "wide");
export function useLayout(): Layout {
  const [layout, setLayout] = useState(layoutNow);
  useEffect(() => {
    const update = () => setLayout(layoutNow());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return layout;
}

/** Keeps the last value mounted while it animates out. */
export function usePresence<T>(value: T | null, ms = 300): { value: T | null; leaving: boolean } {
  const reduce = useSettings((s) => s.reduceMotion);
  const last = useRef<T | null>(value);
  const [, render] = useReducer((n: number) => n + 1, 0);
  const present = value !== null;
  if (present) last.current = value;
  useEffect(() => {
    if (present || last.current === null) return;
    const t = setTimeout(() => {
      last.current = null;
      render();
    }, reduce ? 0 : ms);
    return () => clearTimeout(t);
  }, [present, ms, reduce]);
  return { value: last.current, leaving: !present && last.current !== null };
}

/** Calls the latest version of a function without changing identity. */
export function useEvent<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function useInView(ref: RefObject<Element | null>, margin = "400px"): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    const o = new IntersectionObserver(([e]) => e?.isIntersecting && setSeen(true), { rootMargin: margin });
    o.observe(ref.current);
    return () => o.disconnect();
  }, [seen, ref, margin]);
  return seen;
}

/** Loads something async, ignoring results that arrive after the inputs changed. */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[]): { data: T | null; error: Error | null; loading: boolean; reload: () => void } {
  const [state, setState] = useState<{ data: T | null; error: Error | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [nonce, setNonce] = useState(0);
  const shown = useRef(0);
  useEffect(() => {
    let live = true;
    const again = shown.current !== nonce;
    shown.current = nonce;
    setState((s) => ({ ...s, loading: true, error: null }));
    load().then(
      (data) => live && setState({ data, error: null, loading: false }),
      // A failed refresh leaves what was there.
      (error: Error) => live && setState((s) => ({ data: again ? s.data : null, error, loading: false })),
    );
    return () => {
      live = false;
    };
  }, [...deps, nonce]);
  return { ...state, reload: () => setNonce((n) => n + 1) };
}

/** Loads again when someone comes back from elsewhere, or when `watch` says something changed. */
export function useRefresh(reload: () => void, watch?: (changed: () => void) => () => void): void {
  const run = useEvent(reload);
  useEffect(() => {
    const stops = [onReturn(run), watch?.(run)];
    return () => stops.forEach((stop) => stop?.());
  }, []);
}

/** The menu item under a finger that's still down from opening the menu. */
let hot: HTMLElement | null = null;
function setHot(el: HTMLElement | null): void {
  if (el === hot) return;
  hot?.removeAttribute("data-hot");
  el?.setAttribute("data-hot", "");
  hot = el;
  if (el) haptic("selection");
}

/** The times of a long press, and how far things shrink, are from ContextGesture.swift and ContextControllerSourceNode.swift in Telegram for iOS (GNU GPL v2 or later). */
const SINK_MS = 120;
/**
 * Long press on touch, right click with a mouse. The finger that opened a menu can slide onto an item and let go there
 * to pick it. Letting go without moving only leaves the menu open. When there is nothing to open, `open` returns false,
 * and a long press still counts as a tap.
 */
export function useContextTrigger(open: (at: { x: number; y: number }, el?: HTMLElement) => void | false) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const start = useRef({ x: 0, y: 0 });
  const fired = useRef(false);
  const sinking = useRef<{ timer: ReturnType<typeof setTimeout>; el: HTMLElement }>(undefined);
  const cancel = () => {
    clearTimeout(timer.current);
    clearTimeout(sinking.current?.timer);
    sinking.current?.el.removeAttribute("data-held");
  };
  return {
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      if (!fired.current) open({ x: e.clientX, y: e.clientY });
    },
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0]!;
      fired.current = false;
      start.current = { x: t.clientX, y: t.clientY };
      cancel();
      const el = e.currentTarget as HTMLElement;
      // It gives way a little under the finger, so a hold feels like it's about to do something.
      sinking.current = { el, timer: setTimeout(() => {
        const width = el.offsetWidth;
        el.style.setProperty("--sink", String(Math.max(0.7, (width - 15) / width)));
        el.setAttribute("data-held", "");
      }, SINK_MS) };
      timer.current = setTimeout(() => {
        el.removeAttribute("data-held");
        fired.current = open(start.current, el) !== false;
      }, SINK_MS + 200);
    },
    onTouchMove: (e: React.TouchEvent) => {
      const t = e.touches[0]!;
      const moved = Math.hypot(t.clientX - start.current.x, t.clientY - start.current.y);
      if (!fired.current) return void (moved > 8 && cancel());
      if (moved > 14 || hot) setHot(document.elementFromPoint(t.clientX, t.clientY)?.closest<HTMLElement>("[role=menuitem]:not(:disabled)") ?? null);
    },
    onTouchEnd: (e: React.TouchEvent) => {
      cancel();
      if (!fired.current) return;
      e.preventDefault(); // Don't also click.
      const item = hot;
      setHot(null);
      item?.click();
    },
    onTouchCancel: () => {
      cancel();
      setHot(null);
    },
  };
}

/** iOS drops the click when a finger slides a little or stays a little long. This runs when it lets go on or near the button. */
export function liftToRun(e: React.TouchEvent, run: () => void): void {
  const t = e.changedTouches[0];
  if (e.defaultPrevented || !t) return;
  const b = e.currentTarget.getBoundingClientRect();
  const near = 24;
  if (t.clientX < b.left - near || t.clientX > b.right + near || t.clientY < b.top - near || t.clientY > b.bottom + near) return;
  e.preventDefault(); // Don't also click.
  run();
}

/** Keeps the keyboard focus inside a dialog, closes it on Escape, and gives the focus back afterwards. */
export function useModalFocus(ref: React.RefObject<HTMLElement | null>, onClose: () => void): void {
  const close = useEvent(onClose);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const root = ref.current;
    if (!root?.contains(document.activeElement)) root?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
      if (e.key !== "Tab" || !root) return;
      const items = [...root.querySelectorAll<HTMLElement>("button:not(:disabled), input, textarea, select, a[href], [tabindex='0']")];
      const first = items[0];
      const last = items.at(-1);
      if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last?.focus());
      else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first?.focus());
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      // Something else, such as the chat that was just opened, may have taken the focus already.
      const now = document.activeElement;
      if (!now || now === document.body || root?.contains(now)) before?.focus?.({ preventScroll: true });
    };
  }, []);
}
