import type { Chat } from "./rooms";
import { isQuiet } from "./threadNotify";
import type { ThreadItem } from "./threads";

/**
 * Everything unread in one list, the way Zulip's inbox does it: people first, then each group with its threads underneath.
 * Only the idea comes from there, not the code.
 */
export interface InboxGroup {
  chat: Chat;
  /** Something is unread in the chat itself, not only in its threads. */
  main: boolean;
  threads: ThreadItem[];
  /** Unread replies in threads that aren't in the list yet. */
  elsewhere: number;
  count: number;
}

/** People, then groups, then what's muted, unless one of its threads is meant to be heard. */
export const rank = (g: InboxGroup) => (g.chat.muted && !g.chat.loudThreads ? 2 : g.chat.kind === "dm" ? 0 : 1);

/** `open` is the chat or thread on the screen. It stays although it has just been read, so the list doesn't move under the pointer. */
export function inboxGroups(chats: Iterable<Chat>, threads: readonly ThreadItem[], open: string | null = null): InboxGroup[] {
  const byChat = new Map<string, ThreadItem[]>();
  for (const t of threads) if (t.unread > 0 || t.id === open) byChat.set(t.roomId, [...(byChat.get(t.roomId) ?? []), t]);
  const groups: InboxGroup[] = [];
  for (const chat of chats) {
    if (chat.membership !== "join" || chat.kind === "space" || chat.archived) continue;
    const inside = byChat.get(chat.roomId) ?? [];
    const main = chat.unread > 0 || chat.markedUnread || chat.roomId === open;
    const elsewhere = Math.max(0, chat.threadUnread - inside.reduce((n, t) => n + (isQuiet(t.level) ? 0 : t.unread), 0));
    if (main || inside.length || elsewhere) groups.push({ chat, main, threads: inside, elsewhere, count: chat.unread + chat.threadUnread });
  }
  const newest = (g: InboxGroup) => Math.max(g.main ? g.chat.ts : 0, ...g.threads.map((t) => t.ts));
  return groups.sort((a, b) => rank(a) - rank(b) || newest(b) - newest(a));
}

export interface Place { roomId: string; threadId: string | null }
export interface NextPlace extends Place { chat: Chat; thread?: ThreadItem; count: number }
/** Where reading goes on after `here`: first the rest of the same chat, then down the inbox. What's muted doesn't come up. */
export function nextUnread(chats: Iterable<Chat>, threads: readonly ThreadItem[], here: Place): NextPlace | null {
  const all = inboxGroups(chats, threads).filter((g) => rank(g) < 2).flatMap<NextPlace>(({ chat, main, threads: inside }) => [
    ...(main && !chat.muted ? [{ roomId: chat.roomId, threadId: null, chat, count: chat.unread }] : []),
    ...inside.filter((t) => t.unread > 0 && (t.level === "chat" ? !chat.muted : !isQuiet(t.level))).map((t) => ({ roomId: chat.roomId, threadId: t.id, chat, thread: t, count: t.unread })),
  ]).filter((p) => p.roomId !== here.roomId || p.threadId !== here.threadId);
  return all.find((p) => p.roomId === here.roomId) ?? all[0] ?? null;
}

/** Keeps what was there in its place. New things go to the top, never in between. */
export function settle<T>(now: readonly T[], before: readonly string[], key: (x: T) => string): T[] {
  const place = new Map(before.map((k, i) => [k, i]));
  return [...now.filter((x) => !place.has(key(x))), ...now.filter((x) => place.has(key(x))).sort((a, b) => place.get(key(a))! - place.get(key(b))!)];
}

/** The threads of each chat, the newest first. */
export interface RecentGroup {
  chat: Chat;
  /** Those that are open, and those that are done but have something unread. */
  threads: ThreadItem[];
  /** Done and read. They're behind "Show more". */
  hidden: ThreadItem[];
}
/** `threads` come with the newest first. In a search nothing is hidden. */
export function recentGroups(chats: ReadonlyMap<string, Chat>, threads: readonly ThreadItem[], found?: (t: ThreadItem, chat: Chat) => boolean): RecentGroup[] {
  const groups = new Map<string, RecentGroup>();
  for (const t of threads) {
    const chat = chats.get(t.roomId);
    if (!chat || (found && !found(t, chat))) continue;
    const g = groups.get(t.roomId) ?? { chat, threads: [], hidden: [] };
    groups.set(t.roomId, g);
    (found || !t.done || t.unread > 0 ? g.threads : g.hidden).push(t);
  }
  const newest = (g: RecentGroup) => (g.threads[0] ?? g.hidden[0]!).ts;
  return [...groups.values()].sort((a, b) => newest(b) - newest(a));
}
