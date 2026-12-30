/** The list of threads as the server last told it, kept so it's there at once next time. Encrypted messages stay encrypted. */
import { roomStore } from "./roomStore";

/** One thread, with its events as the server sent them. */
export interface StoredThread { root: object; last: object | null; count: number }
export interface StoredRoom { threads: StoredThread[]; next: string | null }

const store = roomStore<StoredRoom>("kite-threads");
export const putThreads = store.put;
export const getThreads = store.all;
/** Takes everything out of the kept list that was in these messages. True if there was something. */
export async function dropFromThreads(userId: string, roomId: string, deleted: ReadonlySet<string>): Promise<boolean> {
  const old = await store.get(userId, roomId);
  const idOf = (e: object | null) => (e as { event_id?: string } | null)?.event_id ?? "";
  if (!old?.threads.some((t) => deleted.has(idOf(t.root)) || deleted.has(idOf(t.last)))) return false;
  // What a root says about its thread has the last reply in it, too.
  const threads = old.threads.filter((t) => !deleted.has(idOf(t.root))).map((t) => (deleted.has(idOf(t.last)) ? { root: { ...t.root, unsigned: {} }, last: null, count: Math.max(0, t.count - 1) } : t));
  await store.put(userId, roomId, { ...old, threads });
  return true;
}
export const forgetThreads = (userId: string) => store.forget(userId);
