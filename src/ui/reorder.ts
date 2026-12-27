import { useRef } from "react";
import { flushSync } from "react-dom";
import { haptic } from "@/platform";

/**
 * Where a row lands that has been dragged `dy` from its place: the row whose middle its own middle has passed.
 * `rows` are the heights from top to bottom.
 */
export function slotFor(rows: number[], from: number, dy: number): number {
  let to = from;
  let edge = 0;
  if (dy > 0) for (let i = from + 1; i < rows.length && dy > edge + rows[i]! / 2; i++) (edge += rows[i]!), (to = i);
  else for (let i = from - 1; i >= 0 && -dy > edge + rows[i]! / 2; i--) (edge += rows[i]!), (to = i);
  return to;
}
export function moved<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

interface Drag { rows: HTMLElement[]; heights: number[]; from: number; to: number; y: number; ids: string[] }
const sum = (l: number[]) => l.reduce((a, b) => a + b, 0);

/**
 * Lets a list be put in order by a handle on each row. Rows carry `data-sort`. The others make room while the row follows
 * the finger, and the new order counts once it's let go. With a keyboard, the arrow keys on the handle move the row.
 */
export function useReorder(ids: string[], onChange: (ids: string[]) => void) {
  const drag = useRef<Drag | null>(null);
  const place = (d: Drag, dy: number) => {
    const above = sum(d.heights.slice(0, d.from));
    const below = sum(d.heights.slice(d.from + 1));
    const y = Math.max(-above, Math.min(below, dy));
    d.rows[d.from]!.style.translate = `0 ${y}px`;
    const to = slotFor(d.heights, d.from, y);
    if (to === d.to) return;
    d.to = to;
    haptic("selection");
    d.rows.forEach((row, i) => {
      if (i === d.from) return;
      const shift = i > d.from && i <= to ? -1 : i < d.from && i >= to ? 1 : 0;
      row.style.translate = shift ? `0 ${shift * d.heights[d.from]!}px` : "";
    });
  };
  const drop = (keep: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const row = d.rows[d.from]!;
    const list = row.parentElement!;
    const to = keep ? d.to : d.from;
    if (!keep) d.rows.forEach((r, i) => i !== d.from && (r.style.translate = ""));
    // The row glides into its gap first. Only then do the rows really change places, without anything moving on screen.
    row.dataset.sorting = "landing";
    row.style.translate = `0 ${to > d.from ? sum(d.heights.slice(d.from + 1, to + 1)) : -sum(d.heights.slice(to, d.from))}px`;
    setTimeout(() => {
      delete list.dataset.sorting;
      delete row.dataset.sorting;
      for (const r of d.rows) r.style.translate = "";
      if (to !== d.from) flushSync(() => onChange(moved(d.ids, d.from, to)));
    }, 180);
  };
  return (id: string) => ({
    "data-grip": "",
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      const row = e.currentTarget.closest<HTMLElement>("[data-sort]")!;
      const list = row.parentElement!;
      if (e.button || drag.current || list.dataset.sorting !== undefined) return;
      const rows = [...list.querySelectorAll<HTMLElement>(":scope > [data-sort]")];
      const from = rows.indexOf(row);
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { rows, heights: rows.map((r) => r.getBoundingClientRect().height), from, to: from, y: e.clientY, ids };
      list.dataset.sorting = "";
      row.dataset.sorting = "held";
      haptic("medium");
    },
    onPointerMove: (e: React.PointerEvent) => drag.current && place(drag.current, e.clientY - drag.current.y),
    onPointerUp: () => drop(true),
    onPointerCancel: () => drop(false),
    onKeyDown: (e: React.KeyboardEvent) => {
      const from = ids.indexOf(id);
      const to = from + (e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0);
      if (to === from || to < 0 || to >= ids.length) return;
      e.preventDefault();
      onChange(moved(ids, from, to));
    },
  });
}
