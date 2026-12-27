import { useCallback, useEffect, useReducer, useRef } from "react";
import { onPhotosChanged, photoPage, type LibraryItem } from "@/platform/photos";

const PAGE = 120;
export interface Library {
  /** Null until the first answer. */
  total: number | null;
  at(i: number): LibraryItem | undefined;
  /** Loads what is missing between these places. */
  want(from: number, to: number): void;
}
interface Store { album: string; total: number | null; items: LibraryItem[]; asked: Set<number> }

/** One album, loaded in pages as it's scrolled. A library can have tens of thousands of photos. */
export function useLibrary(album: string, open: boolean): Library {
  const [, render] = useReducer((n: number) => n + 1, 0);
  const store = useRef<Store>({ album, total: null, items: [], asked: new Set() });
  const seen = useRef<[number, number]>([0, 0]);
  if (store.current.album !== album) store.current = { album, total: null, items: [], asked: new Set() };
  const want = useCallback((from: number, to: number) => {
    seen.current = [from, to];
    const s = store.current;
    if (!open) return;
    for (let p = Math.floor(Math.max(0, from) / PAGE); p <= Math.floor(Math.max(0, to) / PAGE); p++) {
      if (s.asked.has(p) || (s.total !== null && p * PAGE >= s.total && p > 0)) continue;
      s.asked.add(p);
      photoPage(s.album, p * PAGE, PAGE).then((r) => {
        if (store.current !== s) return;
        s.total = r.total;
        s.items.length = Math.min(s.items.length, r.total);
        r.items.forEach((x, i) => (s.items[p * PAGE + i] = x));
        render();
      }, () => s.asked.delete(p));
    }
  }, [open]);
  useEffect(() => want(0, 0), [want, album]);
  useEffect(() => (open ? onPhotosChanged(() => {
    // What is shown stays until the new list is here.
    store.current = { ...store.current, items: [...store.current.items], asked: new Set() };
    want(...seen.current);
  }) : undefined), [open, want]);
  return { total: store.current.total, at: (i) => store.current.items[i], want };
}
