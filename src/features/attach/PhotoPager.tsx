import { tr } from "@/i18n";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useSound } from "@/audioSession";
import { photoUrl, playablePhoto, type LibraryItem } from "@/platform/photos";
import { useEvent } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { IconButton, Spinner } from "@/ui/kit";
import { attempt } from "@/ui/store";
import { Choice } from "./PhotoGrid";
import type { Edited } from "./AttachSheet";
import type { Library } from "./library";

/** Browsers can't lay out a row of every photo in a large library, so only this many to each side can be reached. */
const REACH = 400;

/** One photo on the whole screen, with the others to its sides. It grows out of its place in the grid and goes back there. */
export function PhotoPager({ library, start, cellOf, chosen, edited, onEdit, onToggle, onClose, foot }: {
  edited: Map<string, Edited>;
  onEdit: (item: LibraryItem) => void;
  library: Library;
  start: number;
  /** Where a photo is in the grid, if it can be seen there. */
  cellOf: (id: string) => Element | null;
  chosen: Map<string, number>;
  onToggle: (item: LibraryItem, on: boolean) => void;
  onClose: () => void;
  foot: (current: LibraryItem | undefined) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(start);
  const [chrome, setChrome] = useState(true);
  const base = Math.max(0, start - REACH);
  const count = Math.min((library.total ?? 1) - base, REACH * 2);
  const item = library.at(index);
  useLayoutEffect(() => {
    strip.current!.scrollLeft = (start - base) * strip.current!.clientWidth;
  }, []);
  useEffect(() => library.want(index - 3, index + 3), [index]);

  /** The picture as it lies in the grid: cut to a square, over its cell. */
  const inGrid = (which: LibraryItem | undefined): Keyframe | null => {
    const cell = which && cellOf(which.id)?.getBoundingClientRect();
    const box = which && strip.current?.querySelector(`[data-photo="${CSS.escape(which.id)}"]`)?.getBoundingClientRect();
    if (!cell || !box?.width) return null;
    const short = Math.min(box.width, box.height);
    const [cutX, cutY] = [(box.width - short) / 2, (box.height - short) / 2];
    return {
      transform: `translate(${cell.left + cell.width / 2 - box.left - box.width / 2}px, ${cell.top + cell.height / 2 - box.top - box.height / 2}px) scale(${cell.width / short})`,
      clipPath: `inset(${cutY}px ${cutX}px)`,
    };
  };
  const fly = (which: LibraryItem | undefined, back: boolean) => {
    const still = document.documentElement.hasAttribute("data-reduce-motion");
    const from = still ? null : inGrid(which);
    const timing: KeyframeAnimationOptions = { duration: still ? 0 : 260, easing: "cubic-bezier(0.3, 0.8, 0.3, 1)", direction: back ? "reverse" : "normal", fill: "both" };
    root.current!.querySelector(".pager-back")!.animate({ opacity: [0, 1] }, timing);
    const box = which && strip.current!.querySelector(`[data-photo="${CSS.escape(which.id)}"]`);
    if (box) {
      const a = box.animate(from ? [from, { transform: "none", clipPath: "inset(0)" }] : { opacity: [0, 1] }, timing);
      if (!back) a.onfinish = () => a.cancel();
    }
  };
  useLayoutEffect(() => fly(library.at(start), false), []);
  const leaving = useRef(false);
  const close = useEvent(() => {
    if (leaving.current) return;
    leaving.current = true;
    root.current!.dataset.leaving = "true";
    fly(item, true);
    setTimeout(onClose, document.documentElement.hasAttribute("data-reduce-motion") ? 0 : 250);
  });
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".editor, .dialog-scrim[data-fit]")) return;
      e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);

  /* Down closes, following the finger. */
  const drag = useRef<{ x: number; y: number; on: boolean } | null>(null);
  const pull = (dy: number, settle = false) => {
    const box = item && strip.current!.querySelector<HTMLElement>(`[data-photo="${CSS.escape(item.id)}"]`);
    const back = root.current!.querySelector<HTMLElement>(".pager-back")!;
    for (const e of [box, back]) if (e) e.style.transition = settle ? "translate 0.25s var(--ease), opacity 0.25s" : "none";
    if (box) box.style.translate = dy ? `0 ${dy}px` : "";
    back.style.opacity = dy ? String(Math.max(0.35, 1 - Math.abs(dy) / 500)) : "";
  };
  const around = [];
  for (let i = Math.max(base, index - 2); i <= Math.min(base + count - 1, index + 2); i++) around.push(i);
  return (
    <div ref={root} className="pager" data-chrome={chrome || undefined} data-own-drag role="group" aria-label={tr`Photo preview`}>
      <div className="pager-back" />
      <div ref={strip} className="pager-strip" onScroll={(e) => {
        const el = e.currentTarget;
        const i = base + Math.round(el.scrollLeft / el.clientWidth);
        if (i !== index && !leaving.current) setIndex(i);
      }}
        onTouchStart={(e) => (drag.current = e.touches.length === 1 ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, on: false } : null)}
        onTouchMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const [dx, dy] = [e.touches[0]!.clientX - d.x, e.touches[0]!.clientY - d.y];
          if (!d.on && Math.hypot(dx, dy) > 8) {
            if (Math.abs(dx) >= Math.abs(dy)) return void (drag.current = null);
            d.on = true;
          }
          if (d.on) pull(dy);
        }}
        onTouchEnd={(e) => {
          const d = drag.current;
          drag.current = null;
          if (!d?.on) return;
          if (Math.abs(e.changedTouches[0]!.clientY - d.y) > 90) close();
          else pull(0, true);
        }}>
        <div style={{ width: `${Math.max(1, count) * 100}%` }}>
          {around.map((i) => {
            const it = library.at(i);
            return <div key={i} className="pager-page" style={{ left: `${((i - base) / Math.max(1, count)) * 100}%`, width: `${100 / Math.max(1, count)}%` }} onClick={() => setChrome((v) => !v)}>{it && <Picture item={it} own={edited.get(it.id)} current={i === index} />}</div>;
          })}
        </div>
      </div>
      <header>
        <IconButton icon="back" size={26} label={tr`Back to all photos`} onClick={close} />
        <div>
          {item && !item.video && <IconButton icon="edit" size={21} label={tr`Edit this photo`} onClick={() => onEdit(item)} />}
          {item && <Choice n={chosen.get(item.id)} label={tr`Choose this one`} onClick={() => onToggle(item, !chosen.has(item.id))} />}
        </div>
      </header>
      <div className="pager-foot sheet-foot">{foot(item)}</div>
    </div>
  );
}

function Picture({ item, own, current }: { item: LibraryItem; own?: Edited; current: boolean }) {
  const [film, setFilm] = useState<string | null | "wait">(null);
  useSound(!!film);
  useEffect(() => {
    if (!current) setFilm(null);
  }, [current]);
  const play = (e: React.MouseEvent) => {
    e.stopPropagation();
    setFilm("wait");
    attempt(async () => setFilm(await playablePhoto(item.id).catch((err: unknown) => { setFilm(null); throw err; })));
  };
  const { w, h } = own ?? item;
  const ratio = w && h ? w / h : 1;
  return (
    // The small picture from the grid stands in while the large one loads.
    <div className="pager-photo" data-photo={item.id} style={{ aspectRatio: String(ratio), width: `min(100vw, ${ratio} * 100dvh)`, backgroundImage: own ? undefined : `url("${photoUrl(item.id, 390)}")` }}>
      {film && film !== "wait" ? <video src={film} autoPlay controls playsInline onClick={(e) => e.stopPropagation()} /> : <img src={own?.url ?? photoUrl(item.id, 1800)} alt="" decoding="async" draggable={false} />}
      {item.video && (film === "wait" ? <span className="media-overlay"><Spinner /></span> : !film && <button type="button" className="media-overlay play" aria-label={tr`Play`} onClick={play}><Icon name="play" size={28} /></button>)}
    </div>
  );
}
