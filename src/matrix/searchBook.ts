/**
 * What the search remembers of one encrypted chat. Servers can't look into those, so Kite reads them itself, from the newest
 * message back, and writes down the words. These are only the rules; reading and storing is in `searchIndex.ts`.
 */
export interface Entry { id: string; ts: number; by: string; text: string; edit?: Edit }
interface Edit { id: string; ts: number; by: string; text: string }
/** One event as the search sees it. Without a text it's nothing to find, but may say something about others. */
export interface Seen { id: string; ts: number; by: string; text?: string; edits?: string; removes?: string }
export interface Book {
  entries: Entry[];
  /** Edits whose message is further up. */
  edits: Record<string, Edit>;
  /** The newest event that was read. Null until something was. */
  top: string | null;
  /** Where the server goes on with what's older. Null at the very beginning of the chat. */
  from: string | null;
  /** The oldest event that was read, in case the server no longer knows that place. */
  last: string | null;
  /** Everything after this time was read. */
  back: number;
  /** What was read earlier, below a part that wasn't yet. Reading goes down to `until` and then on from there. */
  below: { until: string; from: string | null; last: string | null; back: number }[];
  /** Messages this device had no key for, as the server sent them. The key may still come. */
  locked: object[];
}
export const emptyBook = (): Book => ({ entries: [], edits: {}, top: null, from: null, last: null, back: Infinity, below: [], locked: [] });

/** Takes in events, the newest first. */
export function take(book: Book, seen: Seen[]): void {
  const byId = new Map(book.entries.map((e) => [e.id, e]));
  const gone = new Set<string>();
  for (const s of seen) {
    if (s.removes) gone.add(s.removes);
    else if (s.edits && s.text !== undefined) {
      const edit = { id: s.id, ts: s.ts, by: s.by, text: s.text };
      const entry = byId.get(s.edits);
      const known = entry ? entry.edit : book.edits[s.edits];
      if (known && known.ts >= s.ts) continue;
      if (!entry) book.edits[s.edits] = edit;
      // Only whoever wrote it can change it.
      else if (entry.by === s.by) entry.edit = edit;
    } else if (s.text && !byId.has(s.id)) {
      const edit = book.edits[s.id];
      delete book.edits[s.id];
      byId.set(s.id, { id: s.id, ts: s.ts, by: s.by, text: s.text, ...(edit?.by === s.by && { edit }) });
    }
  }
  book.entries = [...byId.values()];
  for (const id of gone) remove(book, id);
}
/** A deleted message leaves nothing here. Without its last edit it's what it was before. */
export function remove(book: Book, id: string): boolean {
  const n = book.entries.length;
  book.entries = book.entries.filter((e) => e.id !== id);
  let changed = book.entries.length !== n;
  // Its key may come later, and then the old copy would bring it back.
  const locked = (book.locked as { event_id?: string }[]).filter((e) => e.event_id !== id);
  if (locked.length !== book.locked.length) (book.locked = locked, (changed = true));
  for (const e of book.entries) if (e.edit?.id === id) (delete e.edit, (changed = true));
  for (const [target, edit] of Object.entries(book.edits)) if (target === id || edit.id === id) (delete book.edits[target], (changed = true));
  return changed;
}

/**
 * Adds the newest part of the chat: unbroken, the newest first, and where it goes on. If it doesn't reach what was read
 * before, what's in between comes first when reading goes on.
 */
export function addNewest(book: Book, ids: { id: string; ts: number }[], from: string | null): void {
  if (!ids.length) return;
  const meets = book.top !== null && ids.some((e) => e.id === book.top);
  if (!meets) {
    if (book.top !== null) book.below.unshift({ until: book.top, from: book.from, last: book.last, back: book.back });
    book.from = from;
    book.last = ids.at(-1)!.id;
    book.back = from ? ids.at(-1)!.ts : -Infinity;
  }
  book.top = ids[0]!.id;
}
/** Adds the next part further up. */
export function addOlder(book: Book, ids: { id: string; ts: number }[], from: string | null): void {
  // Something read earlier can be reached in the middle of a part, and more than one at once.
  while (book.below.length && ids.some((e) => e.id === book.below[0]!.until)) {
    const { from: on, last, back } = book.below.shift()!;
    if (ids.at(-1)!.ts <= back) continue;
    Object.assign(book, { from: on, last, back });
    return;
  }
  book.from = from;
  book.last = ids.at(-1)?.id ?? book.last;
  book.back = from ? Math.min(book.back, ids.at(-1)?.ts ?? book.back) : -Infinity;
}

export const wordsOf = (q: string): string[] => q.toLowerCase().split(/\s+/).filter(Boolean);
/** Every word has to be there, in any order. */
export const hasWords = (text: string, words: string[]): boolean => {
  const t = text.toLowerCase();
  return words.length > 0 && words.every((w) => t.includes(w));
};
export const textOf = (e: Entry): string => e.edit?.text ?? e.text;
export const find = (book: Book, words: string[], notBefore = 0): Entry[] => book.entries.filter((e) => e.ts >= notBefore && hasWords(textOf(e), words));
