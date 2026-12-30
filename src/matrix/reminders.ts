/**
 * "Remind me about this message". Which message and when are kept in the account's own data, so they're the same on every
 * device. The server sees the ids and the time, never the words. A reminder stays until someone ticks it off or removes it.
 *
 * An iPhone gets its reminders in advance and shows them by itself, also while Kite is closed. Elsewhere Kite has to be running.
 */
import { ClientEvent, HTTPError, Method, RoomEvent, SyncState, type MatrixClient, type MatrixEvent } from "matrix-js-sdk";
import { create } from "zustand";
import { APP_NAME, KEYS } from "@/config";
import { tr } from "@/i18n";
import { useLock } from "@/lock";
import { notifications, reminderTag } from "@/platform";
import { getSettings, useSettings } from "@/settings";
import { getClient } from "./client";
import { onDeletion } from "./deletions";
import { memberName, summarize } from "./events";
import { oldestAllowed } from "./offline";
import { useChats } from "./rooms";
import { pushTag } from "./session";

export interface Reminder { eventId: string; roomId: string; threadId?: string; at: number }

/** The server's copy could have been written by anything. */
export function readReminders(content: unknown): Reminder[] {
  const items = (content as { items?: unknown } | undefined)?.items;
  if (!items || typeof items !== "object") return [];
  return Object.entries(items as Record<string, { room?: unknown; thread?: unknown; at?: unknown } | null>)
    .flatMap(([eventId, r]) => (typeof r?.room === "string" && typeof r.at === "number" && Number.isFinite(r.at) ? [{ eventId, roomId: r.room, at: r.at, ...(typeof r.thread === "string" ? { threadId: r.thread } : {}) }] : []))
    .sort((a, b) => a.at - b.at);
}
const write = (all: Reminder[]) => ({ items: Object.fromEntries(all.map((r) => [r.eventId, { room: r.roomId, at: r.at, ...(r.threadId ? { thread: r.threadId } : {}) }])) });

interface Reminders {
  all: Reminder[];
  /** When the list was last looked at. Whatever was due by then has come up. */
  now: number;
}
export const useReminders = create<Reminders>(() => ({ all: [], now: Date.now() }));
export const dueReminders = (s: Reminders) => s.all.filter((r) => r.at <= s.now);
export const reminderOf = (eventId: string) => useReminders.getState().all.find((r) => r.eventId === eventId);

const type = KEYS.reminders as never;
const stored = (client: MatrixClient) => readReminders(client.getAccountData(type)?.getContent());
/** As it is on the server right now. This device may not have heard yet of what another one has just changed. */
const newest = (client: MatrixClient): Promise<Reminder[]> =>
  client.http.authedRequest<unknown>(Method.Get, `/user/${encodeURIComponent(client.getSafeUserId())}/account_data/${encodeURIComponent(KEYS.reminders)}`)
    .catch((e: unknown) => {
      if (e instanceof HTTPError && e.httpStatus === 404) return undefined;
      throw e;
    }).then(readReminders);
/** One change after another: each writes the whole list, and two at once would lose one of them. */
let queue: Promise<unknown> = Promise.resolve();
function change(to: (all: Reminder[]) => Reminder[]): Promise<void> {
  const client = getClient();
  const next = queue.then(async () => {
    const all = to(await newest(client));
    await client.setAccountData(type, write(all) as never);
    useReminders.setState({ all: [...all].sort((a, b) => a.at - b.at), now: Date.now() });
  });
  queue = next.catch(() => undefined);
  return next;
}
export const remind = (r: Reminder) => change((all) => [...all.filter((x) => x.eventId !== r.eventId), r]);
export async function forgetReminder(eventId: string): Promise<void> {
  await change((all) => all.filter((r) => r.eventId !== eventId));
  void notifications.clear([reminderTag(eventId)]).catch(() => undefined);
}

/** Times worth offering, as Telegram does for messages that go out later. */
export function reminderTimes(now = new Date()): [string, number][] {
  const at = (days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).getTime();
  const evening = at(0, 20);
  return [
    [tr`In an hour`, now.getTime() + 3_600_000],
    ...(evening > now.getTime() + 5_400_000 ? [[tr`This evening`, evening] as [string, number]] : []),
    // For someone who's still up after midnight, the morning is today's.
    [tr`Tomorrow morning`, at(1, 9)],
    [tr`Next week`, at((8 - now.getDay()) % 7 || 7, 9)],
  ];
}

const fetched = new Map<string, Promise<MatrixEvent | null>>();
/** The message, also when it isn't in the part of the chat that's loaded. */
export function remindedMessage(r: Reminder): Promise<MatrixEvent | null> {
  const client = getClient();
  const known = client.getRoom(r.roomId)?.findEventById(r.eventId);
  if (known) return Promise.resolve(known);
  const before = fetched.get(r.eventId);
  if (before) return before;
  const asked = client.fetchRoomEvent(r.roomId, r.eventId).then(async (raw) => {
    const ev = client.getEventMapper()(raw);
    await client.decryptEventIfNeeded(ev);
    return ev;
  }).catch(() => (fetched.delete(r.eventId), null));
  fetched.set(r.eventId, asked);
  return asked;
}

const quiet = () => !getSettings().notifyPreview || useLock.getState().on;
const NO_WORDS = { title: APP_NAME, body: tr`You wanted to come back to a message` };
/** What the notification says. With a passcode it only says that there is something, as for messages. */
async function words(client: MatrixClient, r: Reminder): Promise<{ title: string; body: string }> {
  const room = client.getRoom(r.roomId);
  const ev = room && !quiet() ? await remindedMessage(r) : null;
  // Someone may have set a passcode while the message was on its way.
  if (!room || !ev || quiet() || ev.isRedacted() || ev.isDecryptionFailure()) return NO_WORDS;
  // By then the chat may have deleted it by itself.
  const limit = oldestAllowed(room);
  if (limit && ev.getTs() < limit + Math.max(0, r.at - Date.now())) return NO_WORDS;
  const chat = useChats.getState().chats.get(r.roomId);
  return { title: tr`Reminder: ${chat?.name ?? room.name}`, body: `${memberName(room, ev.getSender())}: ${summarize(ev, room)}`.slice(0, 300) };
}

/** Reminders this device has already shown. */
export const remindedKey = (userId: string) => `kite.reminded.${userId}`;
const keyOf = (r: Reminder) => `${r.eventId} ${r.at}`;
const shown = (userId: string): string[] => {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(remindedKey(userId)) ?? "[]");
    return Array.isArray(all) ? (all as string[]) : [];
  } catch {
    return [];
  }
};
/** Timers can't wait longer than about 25 days. */
const LONGEST = 86_400_000;

export function watchReminders(client: MatrixClient): () => void {
  const me = client.getSafeUserId();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let round = 0;
  /** Only after the server has answered is it certain that nothing was ticked off elsewhere in the meantime. */
  let live = false;
  /** Deleted while Kite was closed: that comes with the server's first answer. */
  const early = new Set<string>();
  /** Those whose message is still on its way. */
  const telling = new Set<string>();

  const tell = async () => {
    const mine = ++round;
    if (!live || stopped) return;
    const { all, now } = useReminders.getState();
    const on = getSettings().notifyEnabled;
    // An iPhone does the rest by itself.
    if (notifications.remindsAlone) {
      const coming = on ? await Promise.all(all.filter((r) => r.at > now).slice(0, 50).map(async (r) => ({ ...r, ...(await words(client, r)) }))) : [];
      if (mine === round && !stopped) await notifications.remindLater(coming, pushTag(me), getSettings().notifySound);
      return;
    }
    for (const r of all.filter((x) => x.at <= now)) {
      if (telling.has(keyOf(r)) || shown(me).includes(keyOf(r))) continue;
      telling.add(keyOf(r));
      const [text, { openMessage }] = await Promise.all([words(client, r), import("@/features/chat/navigate")]).finally(() => telling.delete(keyOf(r)));
      if (stopped) return;
      // Written down one by one: if Kite closes in between, the rest still comes.
      const known = useReminders.getState().all.map(keyOf);
      localStorage.setItem(remindedKey(me), JSON.stringify([...shown(me).filter((k) => known.includes(k)), keyOf(r)]));
      if (getSettings().notifyEnabled) await notifications.show({ ...text, roomId: r.roomId, eventId: r.eventId, threadId: r.threadId, reminder: true, sound: getSettings().notifySound, onClick: () => void openMessage(r.roomId, r.eventId, r.threadId ?? null) });
    }
  };
  const look = () => {
    clearTimeout(timer);
    if (stopped) return;
    const now = Date.now();
    useReminders.setState({ now });
    const next = useReminders.getState().all.find((r) => r.at > now);
    if (next) timer = setTimeout(look, Math.min(LONGEST, next.at - now + 50));
    void tell().catch((e: unknown) => console.warn("Could not show a reminder", e));
  };
  const adopt = () => (useReminders.setState({ all: stored(client) }), look());

  const onData = (ev: MatrixEvent) => void (ev.getType() === KEYS.reminders && adopt());
  const onSync = (state: SyncState, _old: SyncState | null, data?: { fromCache?: boolean }) => {
    if (live || data?.fromCache || (state !== SyncState.Syncing && state !== SyncState.Prepared)) return;
    live = true;
    adopt();
    for (const id of early) if (reminderOf(id)) void forgetReminder(id).catch(() => undefined);
    early.clear();
  };
  // A deleted message is nothing to come back to.
  const offDeletion = onDeletion(client, (_, id) => {
    fetched.delete(id);
    if (!live) early.add(id);
    else if (reminderOf(id)) void forgetReminder(id).catch(() => undefined);
  });
  // The iPhone has the words from before an edit. As with deletions, a chat says nothing about one whose message isn't loaded.
  const onEdit = (ev: MatrixEvent) => {
    const id = ev.isRelation("m.replace") ? ev.relationEventId : undefined;
    if (!id || !reminderOf(id)) return;
    fetched.delete(id);
    void Promise.resolve(ev.getDecryptionPromise()).then(tell).catch(() => undefined);
  };
  // What happened in a gap isn't in the news.
  const onGap = () => fetched.clear();
  /** Right away, and for every account, whether or not the server has said anything yet. */
  const hush = () => {
    if (!getSettings().notifyEnabled) void notifications.remindQuietly(null).catch(() => undefined);
    else if (quiet()) void notifications.remindQuietly(NO_WORDS).catch(() => undefined);
  };
  // A device that slept has missed its timer.
  const onSight = () => !document.hidden && look();
  adopt();
  hush();
  client.on(ClientEvent.AccountData, onData);
  client.on(ClientEvent.Sync, onSync);
  client.on(ClientEvent.Event, onEdit);
  client.on(RoomEvent.TimelineReset, onGap);
  document.addEventListener("visibilitychange", onSight);
  const offChange = useReminders.subscribe((s, prev) => void (s.all !== prev.all && look()));
  const offSettings = useSettings.subscribe((s, prev) => void ((s.notifyEnabled !== prev.notifyEnabled || s.notifyPreview !== prev.notifyPreview || s.notifySound !== prev.notifySound) && (hush(), void tell().catch(() => undefined))));
  const offLock = useLock.subscribe((s, prev) => void (s.on !== prev.on && (hush(), void tell().catch(() => undefined))));
  const state = client.getSyncState();
  if (state) onSync(state, null, client.getSyncStateData() ?? undefined);
  return () => {
    stopped = true;
    clearTimeout(timer);
    fetched.clear();
    client.off(ClientEvent.AccountData, onData);
    client.off(ClientEvent.Sync, onSync);
    offDeletion();
    client.off(ClientEvent.Event, onEdit);
    client.off(RoomEvent.TimelineReset, onGap);
    document.removeEventListener("visibilitychange", onSight);
    offChange();
    offSettings();
    offLock();
    useReminders.setState({ all: [] });
  };
}
