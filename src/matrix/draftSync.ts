import { ClientEvent, SyncState, type MatrixClient } from "matrix-js-sdk";
import { setDraft, useDrafts } from "@/drafts";

/**
 * Text that isn't sent yet, on all devices of a person. Matrix has no place for it, and in the account's data the server
 * could read it. So each device sends it to the others directly, encrypted for them, as it does with keys. Only devices
 * the person has verified get it, and only what such a device sent counts. The later change wins.
 */
const TYPE = "app.kite.draft";
/** Someone who stops writing for this long may be reaching for another device. */
const IDLE_MS = 4000;
/** Events have to fit in 64 KB, and encryption makes them bigger. */
const LONGEST = 16_000;

interface Known {
  /** When it changed, by the clock of the device where it did. */
  at: number;
  /** The other devices don't have it yet. */
  waiting?: boolean;
  /** The other devices have some text for this chat, so they need to know when it's gone. */
  shared?: boolean;
}
type Book = Record<string, Known>;
const STORED = "kite.draftSync";
const KEPT = 200;
const load = (): Book => {
  try {
    return (JSON.parse(localStorage.getItem(STORED) ?? "{}") ?? {}) as Book;
  } catch {
    return {};
  }
};
const save = (book: Book) =>
  localStorage.setItem(STORED, JSON.stringify(Object.fromEntries(Object.entries(book).sort(([, a], [, b]) => b.at - a.at).slice(0, KEPT))));
export const forgetDraftSync = (userId: string) => save(Object.fromEntries(Object.entries(load()).filter(([k]) => !k.startsWith(`${userId} `))));

export interface DraftNews { room_id: string; thread_id?: string; text: string; at: number }
export function readNews(c: Record<string, unknown>): DraftNews | null {
  const { room_id, thread_id, text, at } = c;
  if (typeof room_id !== "string" || !room_id.startsWith("!") || typeof text !== "string" || text.length > LONGEST) return null;
  if (typeof at !== "number" || !Number.isFinite(at) || (thread_id !== undefined && typeof thread_id !== "string")) return null;
  return { room_id, text, at, ...(thread_id ? { thread_id } : {}) };
}
/** Whether what another device wrote is newer. Something still being written here isn't replaced under someone's fingers. */
export const isNews = (known: Known | undefined, at: number) => !known?.waiting && at > (known?.at ?? 0);
/** Always after the last change, also when the clocks of two devices differ. */
export const nextTime = (known: Known | undefined, now = Date.now()) => Math.max(now, (known?.at ?? 0) + 1);

const listeners = new Set<(key: string, text: string) => void>();
/** For an open chat: another device changed its text. */
export function onDraftFromElsewhere(f: (key: string, text: string) => void): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}
/** Text that comes from somewhere else than the chat's own field. */
export function putDraft(key: string, text: string): void {
  setDraft(key, text);
  listeners.forEach((f) => f(key, text));
}
let flush: () => void = () => undefined;
/** Someone left a chat, so the text is worth sending now. */
export const draftLeft = () => flush();

export function syncDrafts(client: MatrixClient): () => void {
  const me = client.getSafeUserId();
  const mine = `${me} `;
  const book = load();
  let adopting = false;
  let live = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending: Promise<void> = Promise.resolve();

  const send = async () => {
    const crypto = client.getCrypto();
    const keys = Object.keys(book).filter((k) => k.startsWith(mine) && book[k]!.waiting);
    if (!live || !crypto || !client.clientRunning || !keys.length) return;
    const own = client.getDeviceId();
    const others: { userId: string; deviceId: string }[] = [];
    for (const deviceId of ((await crypto.getUserDeviceInfo([me])).get(me) ?? new Map()).keys() as Iterable<string>)
      if (deviceId !== own && (await crypto.getDeviceVerificationStatus(me, deviceId))?.isVerified()) others.push({ userId: me, deviceId });
    for (const key of keys) {
      const known = book[key]!;
      const text = useDrafts.getState().drafts[key] ?? "";
      const [room_id, thread_id] = key.slice(mine.length).split("|") as [string, string?];
      // Before it goes out: if the text is sent or deleted meanwhile, the others have to hear about that too.
      if (others.length && text) known.shared = true;
      if (others.length && text.length <= LONGEST) await client.encryptAndSendToDevice(TYPE, others, { room_id, ...(thread_id ? { thread_id } : {}), text, at: known.at });
      // Written on while this went out.
      if (book[key] === known) book[key] = { at: known.at, ...(text && others.length ? { shared: true } : {}) };
    }
    save(book);
  };
  flush = () => {
    clearTimeout(timer);
    sending = sending.then(send).catch((e: unknown) => console.warn("Could not send drafts to the other devices", e));
  };

  const offDrafts = useDrafts.subscribe(({ drafts }, { drafts: before }) => {
    // Signing out clears them here, and only here.
    if (adopting || !client.clientRunning) return;
    let changed = false;
    for (const key of new Set([...Object.keys(drafts), ...Object.keys(before)])) {
      if (!key.startsWith(mine) || drafts[key] === before[key]) continue;
      const known = book[key];
      // Most messages are written and sent in one go. Nobody else has heard of those.
      if (!drafts[key] && !known?.shared) delete book[key];
      else book[key] = { ...known, at: nextTime(known), waiting: true };
      changed = true;
    }
    if (!changed) return;
    save(book);
    clearTimeout(timer);
    timer = setTimeout(flush, IDLE_MS);
  });
  const onMessage = ({ message, encryptionInfo }: { message: { type: string; sender: string; content: Record<string, unknown> }; encryptionInfo: { sender: string; senderVerified: boolean } | null }) => {
    if (message.type !== TYPE || !encryptionInfo?.senderVerified || encryptionInfo.sender !== me || message.sender !== me) return;
    const news = readNews(message.content);
    if (!news) return;
    const key = `${mine}${news.room_id}${news.thread_id ? `|${news.thread_id}` : ""}`;
    if (!isNews(book[key], news.at)) return;
    book[key] = { at: news.at, ...(news.text ? { shared: true } : {}) };
    save(book);
    adopting = true;
    try {
      setDraft(key, news.text);
      listeners.forEach((f) => f(key, news.text));
    } finally {
      adopting = false;
    }
  };
  const onSync = (state: SyncState, _old: SyncState | null, data?: { fromCache?: boolean }) => {
    if (live || (state !== SyncState.Syncing && state !== SyncState.Prepared) || data?.fromCache) return;
    live = true;
    flush();
  };
  const onHide = () => document.visibilityState === "hidden" && flush();
  client.on(ClientEvent.ReceivedToDeviceMessage, onMessage as never);
  client.on(ClientEvent.Sync, onSync);
  document.addEventListener("visibilitychange", onHide);
  const now = client.getSyncState();
  if (now) onSync(now, null, client.getSyncStateData() ?? undefined);
  return () => {
    clearTimeout(timer);
    flush = () => undefined;
    live = false;
    offDrafts();
    client.off(ClientEvent.ReceivedToDeviceMessage, onMessage as never);
    client.off(ClientEvent.Sync, onSync);
    document.removeEventListener("visibilitychange", onHide);
  };
}
