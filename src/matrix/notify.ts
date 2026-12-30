import { tr } from "@/i18n";
import { ClientEvent, MatrixEventEvent, RoomEvent, SyncState, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { APP_NAME } from "@/config";
import { isAppFocused, notifications, onReturn, platform } from "@/platform";
import { useLock, useLocked } from "@/lock";
import { getSettings, useSettings } from "@/settings";
import { playNotification } from "@/sounds";
import { openNotified } from "@/features/chat/navigate";
import { useUi } from "@/ui/store";
import { countOwn, readOtherCounts, showOthersOnly } from "./counts";
import { isCallEvent, isMessageLike, memberName, summarize } from "./events";
import { pushWorks, setUpPush } from "./push";
import { useChats, type Chat } from "./rooms";

let clearReadNow: () => void = () => undefined;
/** After a while asleep, when a message and its reading elsewhere may have arrived together. */
export const clearReadNotifications = () => clearReadNow();

/** What was written while nobody was here is no news, and opening the app shouldn't make a sound. */
const NEWS_MS = 10_000;
const ENTRY_MS = 5000;

/** Shows notifications for new messages and keeps the app badge current. */
export function watchNotifications(client: MatrixClient): () => void {
  const startedAt = Date.now();
  let openedAt = startedAt;
  const seen = new Set<string>();
  /** After a gap, one notification per chat says enough. */
  const missed = new Map<string, ReturnType<typeof setTimeout>>();

  const consider = (ev: MatrixEvent, room: Room) => {
    const id = ev.getId();
    if (!id || seen.has(id) || ev.getSender() === client.getUserId()) return;
    // After a while without a connection, only what's still unread and only if nobody is looking.
    const catchingUp = client.getSyncState() === SyncState.Catchup && !isAppFocused() && room.getUnreadNotificationCount() > 0;
    if (ev.getTs() < startedAt - 30_000 || (client.getSyncState() !== SyncState.Syncing && !catchingUp)) return;
    if (!isMessageLike(ev) || isCallEvent(ev)) return;
    if (ev.isBeingDecrypted() || (ev.isEncrypted() && !ev.getClearContent() && !ev.isDecryptionFailure())) return;
    seen.add(id);
    if (seen.size > 500) seen.delete(seen.values().next().value!);
    const settings = getSettings();
    if (!settings.notifyEnabled || !client.getPushActionsForEvent(ev)?.notify) return;
    const looking = () => isAppFocused() && !useLocked.getState().locked && useUi.getState().roomId === room.roomId;
    if (looking()) return;
    // Once pushes arrive, they announce messages while the app is in the background. Two banners would be one too many.
    if (platform === "ios" && !isAppFocused() && pushWorks()) return;
    // On an iPhone nobody looks at, the notification brings its own sound.
    if (settings.notifySound && !catchingUp && ev.getLocalAge() < NEWS_MS && Date.now() - openedAt > ENTRY_MS && !(platform === "ios" && !isAppFocused())) playNotification();
    if (isAppFocused()) return; // The chat list already shows it.
    const chat = useChats.getState().chats.get(room.roomId);
    const sender = memberName(room, ev.getSender());
    // What a passcode hides shouldn't show up on the lock screen either.
    const preview = settings.notifyPreview && !useLocked.getState().locked;
    const text = preview ? summarize(ev, room) : tr`New message`;
    const threadId = ev.threadRootId && ev.threadRootId !== id ? ev.threadRootId : undefined;
    const show = () => void notifications.show({
      title: preview ? (chat?.name ?? room.name) : APP_NAME,
      body: preview && chat?.kind === "group" ? `${sender}: ${text}` : text,
      roomId: room.roomId,
      eventId: id,
      threadId,
      // With a passcode, whoever picks up the device mustn't write in someone's name.
      answer: useLock.getState().on ? undefined : room.maySendMessage() ? "reply" : "read",
      sound: settings.notifySound,
      onClick: () => void openNotified({ roomId: room.roomId, eventId: id, threadId }),
    });
    if (!catchingUp) return show();
    clearTimeout(missed.get(room.roomId));
    missed.set(room.roomId, setTimeout(() => {
      missed.delete(room.roomId);
      // It may have been read in the meantime, here or on another device.
      if (!looking() && room.getUnreadNotificationCount() > 0) show();
    }, 800));
  };
  const onTimeline = (ev: MatrixEvent, room: Room | undefined, toStart: boolean | undefined, _removed: boolean, data: { liveEvent?: boolean }) => {
    if (room && !toStart && data.liveEvent) consider(ev, room);
  };
  const onDecrypted = (ev: MatrixEvent) => {
    const room = client.getRoom(ev.getRoomId());
    if (room) consider(ev, room);
  };
  client.on(RoomEvent.Timeline, onTimeline);
  client.on(MatrixEventEvent.Decrypted, onDecrypted);

  const updateBadge = () => countOwn(client.getSafeUserId(), badgeCount(useChats.getState().chats.values(), getSettings().badgeIncludeMuted));
  const clear = (ids: string[]) => void notifications.clear(ids).catch(() => undefined);
  const read = (c: Chat) => !c.unread && !c.threadUnread;
  const clearRead = () => clear([...useChats.getState().chats.values()].filter(read).map((c) => c.roomId));
  clearReadNow = clearRead;
  const offRead = useChats.subscribe((s, prev) => {
    if (s.chats !== prev.chats) clear([...s.chats.values()].filter((c) => { const was = prev.chats.get(c.roomId); return read(c) && !!was && !read(was); }).map((c) => c.roomId));
  });
  // Chats read elsewhere while this device slept. The counts are right only after the first answer from the server.
  let back = true;
  const offReturn = onReturn(() => ((back = true), (openedAt = Date.now()), void readOtherCounts(client.getSafeUserId())));
  const onSync = (state: SyncState) => {
    if (!back || state !== SyncState.Syncing) return;
    back = false;
    setTimeout(clearRead, 500);
  };
  client.on(ClientEvent.Sync, onSync);
  updateBadge();
  void readOtherCounts(client.getSafeUserId());
  const offChats = useChats.subscribe(updateBadge);
  const offSettings = useSettings.subscribe(updateBadge);
  const offPush = setUpPush(client);

  return () => {
    client.off(RoomEvent.Timeline, onTimeline);
    client.off(MatrixEventEvent.Decrypted, onDecrypted);
    missed.forEach(clearTimeout);
    offPush();
    clearReadNow = () => undefined;
    offChats();
    offRead();
    offReturn();
    client.off(ClientEvent.Sync, onSync);
    offSettings();
    showOthersOnly();
  };
}

/** What the app icon shows. A muted chat stays quiet, apart from the messages that mention the person. */
export function badgeCount(chats: Iterable<Chat>, includeMuted: boolean): number {
  let n = 0;
  for (const c of chats) {
    if (c.kind === "space" || c.archived) continue;
    n += c.muted && !includeMuted ? c.highlight + c.loudThreads : (c.unread || (c.markedUnread ? 1 : 0)) + c.threadUnread;
  }
  return n;
}

/** Follows the "last seen" preference: hidden users never report themselves online. */
export function watchPresence(client: MatrixClient): () => void {
  const apply = () => {
    const share = getSettings().sharePresence;
    const presence = !share ? "offline" : isAppFocused() ? "online" : "unavailable";
    void client.setPresence({ presence }).catch(() => undefined);
    void client.setSyncPresence(share ? undefined : ("offline" as never)).catch(() => undefined);
  };
  apply();
  let prev = getSettings().sharePresence;
  const off = useSettings.subscribe((s) => {
    if (s.sharePresence !== prev) {
      prev = s.sharePresence;
      apply();
    }
  });
  document.addEventListener("visibilitychange", apply);
  return () => {
    off();
    document.removeEventListener("visibilitychange", apply);
  };
}
