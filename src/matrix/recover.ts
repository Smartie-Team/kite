import { type IndexedDBStore, type MatrixClient } from "matrix-js-sdk";
import { databasesOpen, isClosed } from "@/lastingDb";
import { draftKeyOf, setDraft, useDrafts } from "@/drafts";
import { stayOpenFor } from "@/lock";
import { sealedWritten } from "@/sealed";
import { activeAccount } from "./session";
import { beforeRestart, onReturn } from "@/platform";
import { useCall } from "./calls";
import { useGroupCall } from "./groupCall";
import { useUploads } from "./messages";
import { toast } from "@/ui/store";
import { haltPolls, revivePolls, woke, workingFor } from "./poll";

/**
 * Brings Kite back when it stopped receiving and can't go on by itself.
 *
 * iOS ends WebKit's network process when it needs the memory, often while the app is in the background, and the databases
 * with the chats and the encryption keys close with it. lastingDb.ts opens them again without anyone noticing. This is for
 * when that fails, or when it happens in the middle of storing new keys: then nobody knows what was stored, and only a new
 * page helps. Without it Kite looks as if all was well, but can't read what it receives.
 */
let restarting = false;
/** Things that would be lost with the page, such as a recording. */
const busy = new Set<() => boolean>([() => !!useCall.getState().call, () => useGroupCall.getState().status !== "idle",
  // What's still going up, and a recording that failed to: nobody can record the same thing again. Photos can be picked again.
  () => useUploads.getState().uploads.some((u) => !u.error || u.attachment.as === "voice" || u.attachment.as === "round")]);
export const holdRestart = (f: () => boolean) => (busy.add(f), () => void busy.delete(f));

const LAST = "kite.restartedAt";
const WHY = "kite.restarted";
interface Restarted { at: number; why: string }
/** Shown in About, so that a report can say what happened. */
export const lastRestart = (): Restarted | null => JSON.parse(localStorage.getItem(WHY) ?? "null") as Restarted | null;

const CALM_MS = 1500;
let touched = 0;
for (const type of ["touchstart", "touchmove", "touchend", "keydown", "wheel"]) addEventListener(type, () => (touched = Date.now()), { passive: true, capture: true });

const PAUSE_MS = 15_000;
export const justRestarted = () => Date.now() - Number(sessionStorage.getItem(LAST) ?? 0) < 5000;

/**
 * What was being sent goes out after the restart, see unsent.ts. The SDK doesn't write down secret messages before they're
 * encrypted, though, and those would go with the page. Their text waits in the field instead.
 */
export function keepUnsent(client: MatrixClient): void {
  const me = client.getSafeUserId();
  for (const room of client.getRooms()) for (const ev of room.getPendingEvents()) {
    if (!room.hasEncryptionStateEvent() || ev.isEncrypted()) continue;
    const c = ev.getContent();
    if (ev.getId()?.startsWith("$") || ev.getType() !== "m.room.message" || c.msgtype !== "m.text" || c["m.relates_to"]?.rel_type === "m.replace") continue;
    const key = draftKeyOf(me, room.roomId, ev.threadRootId);
    const text = String(c.body ?? "");
    const draft = useDrafts.getState().drafts[key];
    if (text) setDraft(key, draft ? `${text}\n${draft}` : text);
  }
}

export async function restart(client: MatrixClient, why: string): Promise<void> {
  if (restarting) return;
  restarting = true;
  console.warn(`Starting again: ${why}`);
  haltPolls();
  const since = Date.now() - Number(sessionStorage.getItem(LAST) ?? 0);
  if (since < PAUSE_MS) await new Promise((r) => setTimeout(r, PAUSE_MS - since));
  while ([...busy].some((f) => f())) await new Promise((r) => setTimeout(r, 1000));
  // Not under someone's finger.
  for (let i = 0; i < 40 && Date.now() - touched < CALM_MS; i++) await new Promise((r) => setTimeout(r, 250));
  keepUnsent(client);
  sessionStorage.setItem(LAST, String(Date.now()));
  localStorage.setItem(WHY, JSON.stringify({ at: Date.now(), why } satisfies Restarted));
  await beforeRestart();
  await sealedWritten();
  stayOpenFor(activeAccount()?.userId);
  location.reload();
}

/** The SDK deletes everything it stored when a single read or write fails. One that fell into the gap is simply done again. */
export function secondTry(store: IndexedDBStore): void {
  const it = store as unknown as { _backend: Record<string, (...args: unknown[]) => Promise<unknown>> };
  it._backend = new Proxy(it._backend, {
    get: (backend, name: string) => {
      const f = backend[name];
      if (typeof f !== "function") return f;
      return async (...args: unknown[]) => {
        try {
          return await f.apply(backend, args);
        } catch (e) {
          if (!isClosed(e)) throw e;
          await new Promise((r) => setTimeout(r, 500));
          return f.apply(backend, args);
        }
      };
    },
  });
}

/** A device that has just woken up may need a moment. */
const PATIENCE_S = 8;
/**
 * Whether something can still be read. A database that iOS closed says so, or never answers at all. The seconds are counted
 * one by one, because all of them would be over at once after the device was asleep.
 */
export async function answers(read: () => Promise<unknown>, isDead: (e: unknown) => boolean): Promise<boolean> {
  let alive: boolean | undefined;
  read().then(() => (alive = true), (e) => (alive = !isDead(e)));
  for (let s = 0; alive === undefined && s < PATIENCE_S * 4; s++) await new Promise((r) => setTimeout(r, 250));
  return alive ?? false;
}

/**
 * Dealing with an answer takes seconds. Longer than this means that something waits for what never comes. Time spent waiting
 * for the network doesn't count: poll.ts looks after that, and a new page wouldn't reach the server any sooner.
 */
const STUCK_MS = 90_000;
const TICK_MS = 5000;
/** Working on an answer for longer than this is worth a look at the databases. */
const SLOW_MS = 10_000;

/** The device has no room left. */
export const isFull = (e: unknown): boolean => /quota|storage is full|disk (is )?full|not enough (space|storage)|AbortError|transaction (was )?aborted/i.test(`${(e as Error | null)?.name ?? ""} ${String(e)}`);
const FULL_MS = 10_000;

export function watchHealth(client: MatrixClient, store: IndexedDBStore): () => void {
  store.on("closed", () => void restart(client, "the database closed"));
  // The keys are in a database of their own. Without it, new keys would be thrown away one answer after another.
  const crypto = client.getCrypto() as unknown as { processSyncChanges(c: unknown): Promise<unknown> };
  const process = crypto.processSyncChanges.bind(crypto);
  crypto.processSyncChanges = async (changes) => {
    await databasesOpen();
    for (;;) {
      try {
        return await process(changes);
      } catch (e) {
        if (isClosed(e)) {
          void restart(client, "the database with the keys closed");
          return new Promise(() => undefined);
        }
        // The SDK would go on, and the server would take that as "the keys have arrived" and forget them. So wait for room.
        if (!isFull(e) || !client.clientRunning) throw e;
        console.error("No room for new message keys", e);
        toast("Your device is out of storage, so new messages can't come in. Free up some space.");
        await new Promise((r) => setTimeout(r, FULL_MS));
      }
    }
  };

  // Right after coming back, before anyone reads or writes something. Waiting for the next message to fail takes too long.
  const { backend } = store as unknown as { backend: { getClientOptions(): Promise<unknown> } }; // The store's own method would delete everything.
  let looking = false;
  const look = async () => {
    if (looking || restarting || document.hidden) return;
    looking = true;
    const ok = await Promise.all([answers(() => backend.getClientOptions(), () => true), answers(() => client.getCrypto()!.getSessionBackupPrivateKey(), isClosed)]);
    looking = false;
    if (!stopped && !document.hidden && ok.includes(false)) void restart(client, "the databases don't answer");
  };
  let stopped = false;
  const offReturn = onReturn(() => void look());

  woke();
  let tick = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    const slept = now - tick > TICK_MS * 4;
    tick = now;
    // The device was asleep or the page frozen, so the silence means nothing, but the connection may be dead.
    if (slept) return woke(), revivePolls();
    if (workingFor() > SLOW_MS) void look();
    if (workingFor() > STUCK_MS) void restart(client, "an answer never got done");
  }, TICK_MS);
  return () => ((stopped = true), offReturn(), clearInterval(timer));
}
