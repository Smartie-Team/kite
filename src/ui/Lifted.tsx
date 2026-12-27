/**
 * The menu of something held with a finger. The thing itself rises above the blurred screen, with reactions over it and
 * actions under it, and settles back when the menu closes.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MenuList } from "./Menu";
import { closeMenu, type Menu, type MenuItem } from "./store";

const GAP = 8;
const EDGE = 8;
/** Colours a chat's wallpaper sets, which the copy would lose outside the chat. */
const INHERITED = ["--bubble-in", "--bubble-out", "--out-accent", "--meta-out", "--chip", "--bubble-r", "--text-size"];
const calm = () => document.documentElement.hasAttribute("data-reduce-motion") || matchMedia("(prefers-reduced-motion: reduce)").matches;
const SPRING = "cubic-bezier(0.2, 1.1, 0.3, 1)";

/** The safe areas in pixels. A custom property only gives back the env() text. */
function insets(): { top: number; bottom: number } {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;padding-top:var(--sat);padding-bottom:var(--sab)";
  document.body.append(probe);
  const s = getComputedStyle(probe);
  const out = { top: parseFloat(s.paddingTop) || 0, bottom: parseFloat(s.paddingBottom) || 0 };
  probe.remove();
  return out;
}

function copyOf(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.removeAttribute("style");
  // Copies of videos and canvases are empty, so each gets the picture it shows now.
  const from = el.querySelectorAll<HTMLVideoElement | HTMLCanvasElement>("video, canvas");
  copy.querySelectorAll<HTMLElement>("video, canvas").forEach((to, i) => {
    const source = from[i]!;
    const still = document.createElement("canvas");
    still.className = to.className;
    still.width = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
    still.height = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
    try {
      still.getContext("2d")?.drawImage(source, 0, 0);
    } catch { /* It stays empty. */ }
    to.replaceWith(still);
  });
  // The row around it decides corners and colours.
  const row = el.parentElement!.cloneNode(false) as HTMLElement;
  for (const a of ["data-id", "data-read-id", "style"]) row.removeAttribute(a);
  row.append(copy);
  const s = getComputedStyle(el);
  for (const p of INHERITED) row.style.setProperty(p, s.getPropertyValue(p));
  return row;
}

export function Lifted({ menu, el, leaving }: { menu: Menu; el: HTMLElement; leaving: boolean }) {
  const scroll = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const thing = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [box] = useState(() => el.getBoundingClientRect());
  const [more, setMore] = useState<MenuItem[] | null>(null);
  const [top, setTop] = useState<number | null>(null);
  const [safe] = useState(insets);
  const own = box.left + box.width / 2 > innerWidth / 2 && innerWidth - box.right < box.left;

  useLayoutEffect(() => {
    thing.current!.replaceChildren(copyOf(el));
    el.style.visibility = "hidden";
    list.current?.querySelector<HTMLElement>(".menu")?.focus({ preventScroll: true });
    return () => void (el.style.visibility = "");
  }, [el]);

  // As close to where it was as the menu allows. What doesn't fit scrolls, with the actions in view.
  useLayoutEffect(() => {
    const head = bar.current!.offsetHeight ? bar.current!.offsetHeight + GAP + 6 : 0;
    const min = safe.top + EDGE + head;
    const max = innerHeight - safe.bottom - EDGE - list.current!.offsetHeight - GAP - box.height;
    const next = Math.max(min, Math.min(top ?? box.top, max));
    setTop(next);
    if (top === null) {
      thing.current!.parentElement!.style.paddingTop = `${next - head}px`;
      scroll.current!.scrollTop = scroll.current!.scrollHeight;
      const from = box.top - thing.current!.getBoundingClientRect().top;
      if (!calm()) thing.current!.animate([{ transform: `translateY(${from}px) scale(0.97)` }, { transform: "none" }], { duration: 340, easing: SPRING });
    }
  }, [more]);

  useEffect(() => {
    if (!leaving || calm() || !el.isConnected) return;
    // The chat may have moved meanwhile, for example because the keyboard went away.
    const to = el.getBoundingClientRect().top - thing.current!.getBoundingClientRect().top;
    thing.current!.animate([{ transform: "none" }, { transform: `translateY(${to}px)` }], { duration: 220, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "forwards" });
  }, [leaving]);

  const head = bar.current?.offsetHeight ? bar.current.offsetHeight + GAP + 6 : 0;
  const width = 236;
  const left = own || box.width > width ? Math.max(EDGE, Math.min(box.right, innerWidth - EDGE) - width) : Math.max(EDGE, Math.min(box.left, innerWidth - width - EDGE));
  return (
    <div className="lifted" data-leaving={leaving || undefined} data-own={own || undefined}>
      <div className="lifted-blur" />
      <div ref={scroll} className="lifted-scroll" onClick={(e) => !(e.target as Element).closest("button") && closeMenu()}>
        <div className="lifted-column" style={{ paddingTop: top === null ? 0 : top - head, paddingBottom: safe.bottom + EDGE }}>
          <div ref={bar} className="lifted-bar" style={{ top: safe.top + EDGE, marginBottom: menu.header ? GAP + 6 : 0 }}>{menu.header}</div>
          <div ref={thing} className="lifted-thing" aria-hidden style={{ marginLeft: box.left, width: box.width, height: box.height }} />
          <div ref={list} className="lifted-list" style={{ marginLeft: left, width, marginTop: GAP, transformOrigin: own ? "100% 0" : "0 0" }}>
            <MenuList key={more ? "more" : "first"} items={more ?? menu.items} onMore={setMore} onBack={more ? () => setMore(null) : undefined} />
          </div>
        </div>
      </div>
    </div>
  );
}
