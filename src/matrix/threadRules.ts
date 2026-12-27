/**
 * What counts as the name of a thread, and as its "done" mark. The formats and the way to a future standard are in
 * docs/THREADS.md. Nothing here talks to the server.
 */
import type { MatrixEvent, Room } from "matrix-js-sdk";

/**
 * MSC4558. The first is what we send: the name to use until the proposal is accepted. The second is what it becomes.
 * We read both, so once servers know the second, only the order here changes.
 */
export const NAME_TYPES: readonly string[] = ["moe.crafty.matrix.thread_name", "m.thread.name"];
/** Kite's own, in the shape of MSC4558. A standard one would go first here, and ours stays readable. */
export const DONE_TYPES: readonly string[] = ["app.kite.thread_done"];
export const MARK_TYPES: readonly string[] = [...NAME_TYPES, ...DONE_TYPES];
export const LONGEST_NAME = 100;

export interface ThreadMarks {
  /** Empty when the thread has no name. */
  name: string;
  done: { by: string; ts: number } | null;
}

/** The type is hidden in encrypted chats, the relation isn't, so this also knows the ones that can't be read. */
export const markType = (ev: MatrixEvent): string | null => {
  const type = ev.getRelation()?.rel_type;
  return type && MARK_TYPES.includes(type) ? type : null;
};

function powerOf(room: Room, userId: string): number {
  const levels = room.currentState.getStateEvents("m.room.power_levels", "")?.getContent();
  return room.getMember(userId)?.powerLevel ?? levels?.users?.[userId] ?? levels?.users_default ?? 0;
}
/** Whoever started the thread may name it, and moderators may. */
export function mayName(room: Room, starter: string | undefined, userId: string): boolean {
  if (starter === userId) return true;
  const levels = room.currentState.getStateEvents("m.room.power_levels", "")?.getContent();
  const needed = NAME_TYPES.map((t) => levels?.[t] as unknown).find((n) => typeof n === "number") ?? 50;
  return powerOf(room, userId) >= (needed as number);
}

/** The newest one that counts. `events` has each type in the server's order, oldest first. */
function newest(events: readonly MatrixEvent[], types: readonly string[], counts: (ev: MatrixEvent) => boolean): MatrixEvent | null {
  let found: MatrixEvent | null = null;
  for (const type of types) {
    const last = events.findLast((e) => e.getType() === type && markType(e) === type && !e.isRedacted() && counts(e));
    // The server orders each type by itself. Between two types there's only the time to go by.
    if (last && (!found || last.getTs() > found.getTs())) found = last;
  }
  return found;
}

export function readMarks(events: readonly MatrixEvent[], room: Room, starter: string | undefined): ThreadMarks {
  const named = newest(events, NAME_TYPES, (e) => mayName(room, starter, e.getSender()!));
  const done = newest(events, DONE_TYPES, () => true);
  const name = named?.getContent().name as unknown;
  return {
    name: typeof name === "string" ? [...name.trim()].slice(0, LONGEST_NAME).join("") : "",
    done: done?.getContent().done === true ? { by: done.getSender()!, ts: done.getTs() } : null,
  };
}
