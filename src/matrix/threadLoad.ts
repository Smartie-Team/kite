/**
 * The SDK loads a thread once, when it first hears of it. If that fails, for example without a network, the thread keeps only
 * what comes in by itself later: it opens without its first message, and counts what it doesn't have.
 */
import { tr } from "@/i18n";
import { ClientEvent, type MatrixClient } from "matrix-js-sdk";
import { Thread } from "matrix-js-sdk/lib/models/thread";
import { useClientStore } from "./client";

type Inside = { initialEventsFetched: boolean; processRootEventPromise?: Promise<void>; initalEventFetchProm?: Promise<unknown>; updateThreadMetadata(): Promise<void> };

/** Waits until a thread has loaded, and tries again if it hadn't worked. */
export async function loadThread(thread: Thread): Promise<void> {
  const t = thread as unknown as Inside;
  if (t.initialEventsFetched || !Thread.hasServerSideSupport) return;
  try {
    await t.processRootEventPromise;
    await t.initalEventFetchProm;
  } catch {
    t.processRootEventPromise = undefined;
    t.initalEventFetchProm = undefined;
    await t.updateThreadMetadata();
    if (!t.initialEventsFetched) throw new Error(tr`Couldn't load this thread`);
  }
}

const FIRST_MS = 1000;
const TRIES = 6;
/**
 * Loads what failed as soon as the server answers again, whether anyone has opened it or not. The news of a reply often still
 * comes through when the connection goes, and what's needed to show it doesn't.
 */
export function mendThreads(client: MatrixClient): () => void {
  let stopped = false;
  const known = new WeakSet<Thread>();
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const mend = async (thread: Thread) => {
    for (let tries = 0; tries < TRIES && !stopped; ) {
      try {
        return await loadThread(thread);
      } catch { /* Below. */ }
      await wait(FIRST_MS * 2 ** tries);
      // Without a connection there's no use in trying, and it says nothing about the thread.
      if (useClientStore.getState().connection === "online") tries++;
      else while (!stopped && useClientStore.getState().connection !== "online") await wait(FIRST_MS);
    }
  };
  const look = () => {
    for (const room of client.getRooms()) for (const thread of room.getThreads()) {
      const t = thread as unknown as Inside;
      if (t.initialEventsFetched || !t.processRootEventPromise || known.has(thread)) continue;
      known.add(thread);
      void mend(thread).finally(() => known.delete(thread));
    }
  };
  client.on(ClientEvent.Sync, look);
  return () => {
    stopped = true;
    client.off(ClientEvent.Sync, look);
  };
}
