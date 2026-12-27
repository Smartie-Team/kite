/** An archived chat comes back when someone writes there, unless it's muted, like in Telegram. */
import type { MatrixClient } from "matrix-js-sdk";
import { KEYS } from "@/config";
import { setArchived, useChats, type Chat } from "./rooms";

/** `after` is when the last message was written before the chat went to the archive. Chats that another app put there have none and stay. */
export const comesBack = (c: Chat, after: unknown): boolean =>
  c.archived && !c.muted && c.membership === "join" && c.unread + c.threadUnread > 0 && typeof after === "number" && c.ts > after;

export function watchArchive(client: MatrixClient): () => void {
  const moving = new Set<string>();
  const check = () => {
    for (const c of useChats.getState().chats.values()) {
      if (!c.archived || moving.has(c.roomId)) continue;
      if (!comesBack(c, client.getRoom(c.roomId)?.getAccountData(KEYS.archived)?.getContent().after)) continue;
      moving.add(c.roomId);
      void setArchived(c.roomId, false).catch((e) => console.warn("Could not take a chat out of the archive", e)).finally(() => setTimeout(() => moving.delete(c.roomId), 5000));
    }
  };
  check();
  return useChats.subscribe(check);
}
