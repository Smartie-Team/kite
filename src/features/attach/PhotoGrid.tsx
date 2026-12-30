import { tr, translate } from "@/i18n";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { photoUrl, type LibraryItem } from "@/platform/photos";
import { useEvent } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { duration } from "@/ui/time";
import type { Edited } from "./AttachSheet";
import type { Library } from "./library";
import { LiveCamera } from "./LiveCamera";

const GAP = 1;
const AHEAD = 4;

/** All photos, newest first, with the camera in the first place. Only the rows near the screen exist. */
export function PhotoGrid({ library, edited, chosen, onToggle, onOpen, onCamera, live }: {
  edited: Map<string, Edited>;
  library: Library;
  /** The place of each chosen photo in the message, from 1. */
  chosen: Map<string, number>;
  onToggle: (item: LibraryItem, on: boolean) => void;
  onOpen: (index: number, cell: Element) => void;
  onCamera?: () => void;
  /** What the camera sees shows in its cell. */
  live?: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [rows, setRows] = useState({ from: 0, to: 12 });
  const cols = width > 560 ? 5 : 3;
  const size = (width - GAP * (cols - 1)) / cols;
  const step = size + GAP;
  const first = onCamera ? 1 : 0;
  const total = library.total ?? 0;
  const count = Math.ceil((total + first) / cols);

  const look = useEvent(() => {
    const el = list.current;
    if (!el || !(step > GAP)) return;
    const from = Math.max(0, Math.floor(el.scrollTop / step) - AHEAD);
    const to = Math.ceil((el.scrollTop + el.clientHeight) / step) + AHEAD;
    library.want(from * cols - first, to * cols);
    if (from !== rows.from || to !== rows.to) setRows({ from, to });
  });
  useLayoutEffect(() => {
    const el = list.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(look, [width, library.total]);

  /* Sliding a finger sideways over photos chooses them, or lets them go when the first one was chosen. From Telegram's MediaPickerGridSelectionGesture. */
  const under = useEvent((x: number, y: number): LibraryItem | undefined => {
    const el = list.current!;
    const box = el.getBoundingClientRect();
    const col = Math.floor((x - box.left) / step);
    if (col < 0 || col >= cols) return undefined;
    return library.at(Math.floor((y - box.top + el.scrollTop) / step) * cols + col - first);
  });
  const set = useEvent((item: LibraryItem | undefined, on: boolean) => {
    if (item && chosen.has(item.id) !== on) onToggle(item, on);
  });
  const has = useEvent((item: LibraryItem | undefined) => !!item && chosen.has(item.id));
  useEffect(() => {
    const el = list.current!;
    let start: { x: number; y: number } | null = null;
    let selecting: boolean | null = null;
    const down = (e: TouchEvent) => {
      const t = e.touches[0]!;
      start = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
      selecting = null;
    };
    const move = (e: TouchEvent) => {
      if (!start) return;
      const { clientX: x, clientY: y } = e.touches[0]!;
      if (selecting === null) {
        if (Math.abs(y - start.y) > 5) return void (start = null);
        if (Math.abs(x - start.x) <= 8) return;
        const begun = under(start.x, start.y);
        selecting = !has(begun);
        el.style.overflowY = "hidden";
        set(begun, selecting);
      }
      e.preventDefault();
      set(under(x, y), selecting);
    };
    const up = () => {
      start = null;
      el.style.overflowY = "";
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

  const toggle = useEvent(onToggle);
  const show = useEvent(onOpen);
  const cells = [];
  if (width) {
    for (let slot = rows.from * cols; slot < Math.min((rows.to + 1) * cols, total + first); slot++) {
      const place = { width: size, height: size, transform: `translate(${(slot % cols) * step}px, ${Math.floor(slot / cols) * step}px)` };
      if (slot < first) cells.push(<button key="camera" type="button" className="pick pick-camera" style={place} aria-label={tr`Camera`} onClick={onCamera}>{live && <LiveCamera />}<Icon name="camera" size={34} stroke={1.6} /></button>);
      else {
        const item = library.at(slot - first);
        cells.push(<Cell key={item?.id ?? slot} own={item && edited.get(item.id)?.url} index={slot - first} item={item} n={item && chosen.get(item.id)} x={place.transform} size={size} onToggle={toggle} onOpen={show} />);
      }
    }
  }
  return (
    <div ref={list} className="photo-grid" data-list onScroll={look}>
      <div className="photo-grid-all" style={{ height: count * step }}>{cells}</div>
    </div>
  );
}

const Cell = memo(function Cell({ index, item, own, n, x, size, onToggle, onOpen }: { index: number; item?: LibraryItem; own?: string; n?: number; x: string; size: number; onToggle: (item: LibraryItem, on: boolean) => void; onOpen: (index: number, cell: Element) => void }) {
  const what = item?.video ? "video" : "photo";
  return (
    <div className="pick" data-id={item?.id} data-on={n ? true : undefined} style={{ width: size, height: size, transform: x }}>
      {item && (
        <>
          <button type="button" className="pick-open" aria-label={`${translate(`Open ${what}`)} ${index + 1}`} onClick={(e) => onOpen(index, e.currentTarget)}>
            <img src={own ?? photoUrl(item.id, Math.min(600, Math.ceil(size * devicePixelRatio)))} alt="" decoding="async" draggable={false} />
            {item.video && <span className="pick-time"><Icon name="video" size={13} />{duration(item.seconds * 1000)}</span>}
          </button>
          <Choice n={n} label={`${translate(`Choose ${what}`)} ${index + 1}`} onClick={() => onToggle(item, !n)} />
        </>
      )}
    </div>
  );
});

/** The circle that chooses a photo and says which place it has. */
export function Choice({ n, label, onClick }: { n?: number; label: string; onClick: () => void }) {
  return (
    <button type="button" className="choice" aria-label={label} aria-pressed={!!n} onClick={onClick}>
      <span>{n ? <b key={n}>{n}</b> : null}</span>
    </button>
  );
}
