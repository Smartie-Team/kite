/** Mentions in a group that haven't been on screen yet. The "@" button leads through them, oldest first, like in Telegram. */
import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import { useCallback, useMemo, useState } from "react";
import { isMessageLike } from "@/matrix/events";
import { readTs } from "@/matrix/strays";

/** Up to when the chat had been read, and the last message read by then. */
export interface ReadUntil { id: string | null; ts: number }
export function readUntil(room: Room, me: string): ReadUntil {
  const ts = readTs(room, me);
  return { id: room.getEventReadUpTo(me), ts: ts === Infinity ? Date.now() : ts };
}

export const isNewMention = (client: MatrixClient, ev: MatrixEvent, read: ReadUntil): boolean =>
  ev.getTs() >= read.ts && ev.getId() !== read.id && ev.getSender() !== client.getUserId() && !ev.isRedacted() && isMessageLike(ev) && !!client.getPushActionsForEvent(ev)?.tweaks?.highlight;

export function useMentions(client: MatrixClient, room: Room, events: MatrixEvent[], tick: number, on: boolean) {
  const [read] = useState(() => readUntil(room, client.getSafeUserId()));
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const ids = useMemo(
    () => (on ? events.filter((e) => !seen.has(e.getId()!) && isNewMention(client, e, read)).map((e) => e.getId()!) : []),
    [on, events, events.length, tick, seen],
  );
  /** Takes away those that are on screen now, and those that aren't drawn at all. */
  const look = useCallback((list: HTMLElement, top: number, bottom: number) => {
    const gone = ids.filter((id) => {
      const el = list.querySelector(`[data-id="${CSS.escape(id)}"], [data-ids~="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      return !el || (el.top < bottom - 20 && el.bottom > top + 20);
    });
    if (gone.length) setSeen((s) => new Set([...s, ...gone]));
  }, [ids]);
  return { ids, look };
}
