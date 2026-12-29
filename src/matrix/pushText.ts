import { MatrixEventEvent, RoomEvent, type MatrixClient, type MatrixEvent } from "matrix-js-sdk";
import { PUSH_GATEWAY_URL } from "@/config";
import { platform, secureStore, systemCalls } from "@/platform";
import { useLock } from "@/lock";
import { useSettings } from "@/settings";
import { useChats, type Chat } from "./rooms";
import { pushTag } from "./session";

/**
 * A push says only which message it is about. The notification extension (ios/App/Notify) turns that into words while Kite is
 * closed, and it can't open Kite's own database. So Kite leaves it what it needs in the iPhone's keychain: the names of chats,
 * and the keys of messages that are being written now.
 */
const INFO = "kite.push";
const KEYS = "kite.keys.";
/** What was done on notifications and isn't carried out yet, see Answers.swift. */
const ANSWERS = "kite.answers";
/** Everyone in a chat writes with their own key, and gets a new one every hundred messages or every week. */
const PER_ROOM = 60;

type Machine = { exportRoomKeys(wanted: (s: { roomId: { toString(): string }; sessionId: string }) => boolean): Promise<string> };

/** Adds keys at the end, and drops the oldest ones. */
export function mergeKeys(have: Record<string, string>, add: Record<string, string>): Record<string, string> {
  const all = Object.entries(have).filter(([id]) => !(id in add)).concat(Object.entries(add));
  return Object.fromEntries(all.slice(-PER_ROOM));
}

/** What the app icon counts and the server doesn't. The number in a push is the server's, so the extension adds this. */
export function onlyKiteCounts(chats: Iterable<Chat>, includeMuted: boolean): number {
  let n = 0;
  for (const c of chats) {
    if (c.kind === "space" || c.archived || (c.muted && !includeMuted)) continue;
    n += c.membership === "invite" || (c.markedUnread && !c.unread) ? 1 : 0;
    n += c.heldThreads;
  }
  return n;
}

let flushNow: () => Promise<void> = async () => undefined;
let flushing = Promise.resolve();
let stopNow: () => void = () => undefined;
/** Before iOS stops the app. */
export const savePushText = () => flushNow();

export function watchPushText(client: MatrixClient, baseUrl: string): () => void {
  if (platform !== "ios" || !PUSH_GATEWAY_URL) return () => undefined;
  const saved = new Set<string>();
  const wanted = new Map<string, Set<string>>();
  let lastInfo = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const writeInfo = async () => {
    const { notifyPreview, notifySound, badgeIncludeMuted } = useSettings.getState();
    const chats = Object.fromEntries([...useChats.getState().chats.values()].filter((c) => c.kind !== "space").map((c) => [c.roomId, { name: c.name, direct: !!c.peerId, encrypted: !!client.getRoom(c.roomId)?.hasEncryptionStateEvent(), ...(client.getRoom(c.roomId)?.maySendMessage() === false ? { readOnly: true } : {}) }]));
    // Closing Kite locks it, so with a passcode the words stay hidden.
    const info = JSON.stringify({ userId: client.getUserId(), tag: pushTag(client.getSafeUserId()), baseUrl, preview: notifyPreview && !useLock.getState().on, answers: !useLock.getState().on, sound: notifySound, uncounted: onlyKiteCounts(useChats.getState().chats.values(), badgeIncludeMuted), chats });
    if (info === lastInfo) return;
    await secureStore.set(INFO, info);
    lastInfo = info;
  };
  const writeKeys = async () => {
    if (!wanted.size) return;
    const batch = new Map(wanted);
    wanted.clear();
    try {
      const machine = (client.getCrypto() as unknown as { olmMachine: Machine }).olmMachine;
      const found = JSON.parse(await machine.exportRoomKeys((s) => !!batch.get(s.roomId.toString())?.has(s.sessionId))) as { room_id: string; session_id: string; session_key: string }[];
      for (const roomId of batch.keys()) {
        const add = Object.fromEntries(found.filter((k) => k.room_id === roomId).map((k) => [k.session_id, k.session_key]));
        if (!Object.keys(add).length || stopped) continue;
        const have = JSON.parse((await secureStore.get(KEYS + roomId)) ?? "{}") as Record<string, string>;
        await secureStore.set(KEYS + roomId, JSON.stringify(mergeKeys(have, add)));
      }
    } catch (e) {
      // Asked for again with the next message.
      for (const [roomId, ids] of batch) for (const id of ids) saved.delete(`${roomId} ${id}`);
      console.warn("Could not save keys for notifications", e);
    }
  };
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    return (flushing = flushing.then(async () => {
      if (stopped) return;
      await writeInfo().catch((e) => console.warn("Could not save names for notifications", e));
      await writeKeys();
    }));
  };
  const soon = () => void (timer ??= setTimeout(() => void flush(), 1500));
  const note = (ev: MatrixEvent) => {
    if (!ev.isEncrypted() || ev.isDecryptionFailure()) return;
    const roomId = ev.getRoomId();
    const id = (ev.getWireContent() as { session_id?: string }).session_id;
    if (!roomId || !id || saved.has(`${roomId} ${id}`)) return;
    saved.add(`${roomId} ${id}`);
    wanted.set(roomId, (wanted.get(roomId) ?? new Set()).add(id));
    soon();
  };
  const onTimeline = (ev: MatrixEvent, _room: unknown, toStart?: boolean) => void (!toStart && note(ev));
  // Scrolling back through history decrypts old messages, whose keys no new message will use.
  const onDecrypted = (ev: MatrixEvent) => void (ev.getTs() > Date.now() - 14 * 86_400_000 && note(ev));

  for (const room of client.getRooms()) for (const ev of room.getLiveTimeline().getEvents().slice(-30)) note(ev);
  client.on(RoomEvent.Timeline, onTimeline);
  client.on(MatrixEventEvent.Decrypted, onDecrypted);
  const offs = [useChats.subscribe((s, p) => s.chats !== p.chats && soon()), useSettings.subscribe(soon), useLock.subscribe(() => void flush())];
  flushNow = flush;
  soon();
  return (stopNow = () => {
    stopped = true;
    clearTimeout(timer);
    flushNow = async () => undefined;
    client.off(RoomEvent.Timeline, onTimeline);
    client.off(MatrixEventEvent.Decrypted, onDecrypted);
    offs.forEach((off) => off());
  });
}

/** Signing out takes everything back. */
export async function forgetPushText(): Promise<void> {
  if (platform !== "ios") return;
  stopNow();
  await flushing;
  await secureStore.remove(INFO);
  await secureStore.remove(ANSWERS);
  await secureStore.removeAll(KEYS);
  await systemCalls.forget();
}
