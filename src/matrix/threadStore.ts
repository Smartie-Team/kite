/** The list of threads as the server last told it, kept so it's there at once next time. Encrypted messages stay encrypted. */
import { roomStore } from "./roomStore";

/** One thread, with its events as the server sent them. */
export interface StoredThread { root: object; last: object | null; count: number }
export interface StoredRoom { threads: StoredThread[]; next: string | null }

const store = roomStore<StoredRoom>("kite-threads");
export const putThreads = store.put;
export const getThreads = store.all;
export const forgetThreads = (userId: string) => store.forget(userId);
