/** Mentions that haven't been on screen yet, in a group or one of its threads. The "@" button leads through them, oldest first, like in Telegram. */
import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import { useCallback, useMemo, useRef, useState } from "react";
import { isMentionOf } from "@/matrix/events";

const NONE: MatrixEvent[] = [];

/**
 * `unseen` are the unread ones among `events`. A mention stays until it was on screen, also when someone goes past it to the end.
 * `reached` is false while the chat shows an older part. Then those further down, which came last, are in the chat's live timeline.
 */
export function useMentions(client: MatrixClient, room: Room, events: MatrixEvent[], tick: number, { on, unseen, readTs, reached }: { on: boolean; unseen: Set<string>; readTs: number | undefined; reached: boolean }) {
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const known = useRef(new Set<string>());
  const later = on && !reached && readTs !== undefined ? room.getLiveTimeline().getEvents() : NONE;
  const ids = useMemo(() => {
    if (!on) return [];
    for (const e of events) if (unseen.has(e.getId()!)) known.current.add(e.getId()!);
    const here = new Set(events.map((e) => e.getId()));
    const all = [...events.filter((e) => known.current.has(e.getId()!)), ...later.filter((e) => !here.has(e.getId()) && e.getTs() > readTs! && !e.threadRootId)];
    return all.filter((e) => !gone.has(e.getId()!) && isMentionOf(client, e)).map((e) => e.getId()!);
  }, [on, events, events.length, later, later.length, unseen, readTs, tick, gone]);
  const drop = useCallback((seen: string[]) => void (seen.length && setGone((s) => new Set([...s, ...seen]))), []);
  /** Takes away those that are on screen now, and those that aren't drawn at all. */
  const look = useCallback((list: HTMLElement, top: number, bottom: number) => {
    const here = new Set(events.map((e) => e.getId()));
    drop(ids.filter((id) => {
      const el = list.querySelector(`[data-id="${CSS.escape(id)}"], [data-ids~="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      return el ? el.top < bottom - 20 && el.bottom > top + 20 : here.has(id);
    }));
  }, [ids, events]);
  return { ids, look, drop };
}
