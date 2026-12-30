import { type MatrixClient, type MatrixEvent } from "matrix-js-sdk";
import { isMentionOf } from "./events";
import type { Chat } from "./rooms";

export interface Mention { roomId: string; id: string; threadId: string | null; ts: number; unread: boolean; event: MatrixEvent }

const MOST = 100;
/** The messages that mention someone, the newest first, from the part of each chat that's loaded on the device. */
export function mentionsOf(client: MatrixClient, chats: Iterable<Chat>): Mention[] {
  const me = client.getSafeUserId();
  const found = new Map<string, Mention>();
  for (const chat of chats) {
    if (chat.membership !== "join" || chat.kind === "space") continue;
    const room = client.getRoom(chat.roomId);
    if (!room) continue;
    // While a thread is being loaded, what was said in it waits outside its timeline. Without that, a row would be gone for a moment.
    const all = [...room.getLiveTimeline().getEvents(), ...room.getThreads().flatMap((t) => [...t.liveTimeline.getEvents(), ...(t.replayEvents ?? []), t.replyToEvent])];
    for (const ev of all) {
      const id = ev?.getId();
      if (!ev || !id || found.has(id) || ev.status || !isMentionOf(client, ev)) continue;
      const threadId = ev.threadRootId && ev.threadRootId !== id ? ev.threadRootId : null;
      found.set(id, { roomId: chat.roomId, id, threadId, ts: ev.getTs(), unread: (threadId ? chat.threadUnread : chat.unread) > 0 && !room.hasUserReadEvent(me, id), event: ev });
    }
  }
  return [...found.values()].sort((a, b) => b.ts - a.ts).slice(0, MOST);
}
