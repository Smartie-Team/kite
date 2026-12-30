import {
  Direction,
  EventTimeline,
  RoomEvent,
  SyncState,
  TimelineWindow,
  type EventTimelineSet,
  type MatrixEvent,
  type Room,
} from "matrix-js-sdk";
import { tr } from "@/i18n";
import { loadThread } from "@/matrix/threadLoad";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { caughtUp, getClient } from "@/matrix/client";
import { captionOf, isCallEvent, isMessageLike, isVisible, joinedBy, serviceText } from "@/matrix/events";
import { useRoomTick } from "@/matrix/hub";
import { isAppFocused, isTouch } from "@/platform";
import { dayKey } from "@/ui/time";

const PAGE = 40;
const WINDOW = 500;
/** What a chat opens with. The rest of the page follows once the screen has stopped moving. */
const FIRST = 24;
const SCREENFUL = 16;
const SLIDE_MS = isTouch ? 380 : 0;

export interface TimelineApi {
  events: MatrixEvent[];
  loading: boolean;
  /** False while the chat is still sliding in. */
  settled: boolean;
  loadingOlder: boolean;
  canLoadOlder: boolean;
  canLoadNewer: boolean;
  /** True when the window includes the newest message. */
  live: boolean;
  /** Also true while the newest messages are being fetched after a gap. */
  follows: boolean;
  error: string | null;
  loadOlder(): void;
  loadNewer(): void;
  /** Loads the timeline around an event. Resolves once it's in `events`. */
  focus(eventId: string | null): Promise<void>;
  tick: number;
}

/** Where to open a chat with unread messages. */
export interface ReadPlace {
  /** The last message that was read, when this device has it. */
  id?: string;
  /** Otherwise the ways to find it on the server, the best one first. */
  far?: (() => Promise<string | null>)[];
  /** In threads: whether these messages go back to where reading stopped. That much is loaded before anything is shown. */
  reaches?: (events: MatrixEvent[]) => boolean;
}
/** How long to look for that place before the chat opens at its end after all. */
const PATIENCE = 6000;
const fromOthers = (events: MatrixEvent[], me: string) => events.filter((e) => e.getSender() !== me && isMessageLike(e) && !e.isRedacted());

/** A window onto a room's (or thread's) history that follows live updates. `found` hears of a far place just before it shows. */
export function useTimeline(room: Room, threadId: string | null, initialEventId: string | null, place: ReadPlace | null = null, found?: (id: string) => void, atEnd: () => boolean = () => true): TimelineApi {
  const tick = useRoomTick(room.roomId);
  const [, render] = useReducer((n: number) => n + 1, 0);
  // Messages that are on this device are there in the very first frame.
  const [first] = useState(() => {
    if (threadId || initialEventId || place?.far) return null;
    const w = new TimelineWindow(getClient(), room.getUnfilteredTimelineSet(), { windowLimit: WINDOW });
    void w.load(undefined, room.getRoomUnreadNotificationCount() > FIRST / 2 ? PAGE : FIRST);
    const seen = () => w.getEvents().filter((e) => isVisible(e, room)).length;
    // Reactions, edits and calls count as events too, so take more of what's here until the screen is full.
    while (seen() < SCREENFUL && w.extend(Direction.Backward, FIRST));
    // Everything back to where reading stopped, or the chat would open at its end.
    while (place?.id && !w.getEvents().some((e) => e.getId() === place.id) && w.extend(Direction.Backward, 100));
    return seen() ? w : null;
  });
  const searching = useRef(!!place?.reaches);
  const [loading, setLoading] = useState(!first);
  const [settled, settle] = useState(!SLIDE_MS);
  const still = useRef<Promise<void> | null>(null);
  still.current ??= new Promise((r) => setTimeout(r, SLIDE_MS));
  const [error, setError] = useState<string | null>(null);
  const win = useRef<TimelineWindow | null>(first);
  const busy = useRef({ older: false, newer: false });
  const generation = useRef(0);
  /** After a gap, until the newest messages are here again. Whoever followed the chat before still does. */
  const returning = useRef(false);

  const timelineSet = (): EventTimelineSet => {
    if (!threadId) return room.getUnfilteredTimelineSet();
    const root = room.findEventById(threadId);
    const thread = room.getThread(threadId) ?? room.createThread(threadId, root, [], true);
    return thread.timelineSet;
  };

  const focus = async (eventId: string | null, ready?: TimelineWindow, far = false) => {
    const gen = ++generation.current;
    if (eventId) returning.current = false;
    setError(null);
    const next = ready ?? new TimelineWindow(getClient(), timelineSet(), { windowLimit: WINDOW });
    try {
      if (!ready) await next.load(eventId ?? undefined, PAGE);
      if (far && eventId) {
        // Where reading stopped may be the last thing this device has. What came after it is what people want to see.
        const news = () => {
          const events = next.getEvents();
          return fromOthers(events.slice(events.findIndex((e) => e.getId() === eventId) + 1), getClient().getSafeUserId()).length >= SCREENFUL;
        };
        if (!next.getEvents().some((e) => e.getId() === eventId)) throw new Error(tr`That message isn't part of the chat`);
        for (let i = 0; i < 4 && gen === generation.current && !news() && next.canPaginate(Direction.Forward); i++) await next.paginate(Direction.Forward, PAGE);
      }
      if (gen !== generation.current) return;
      if (far && eventId) found?.(eventId);
      // Show what's stored on the device straight away. Fetching more must not hold it back or, offline, hide it.
      const unreadHere = () => !searching.current || !next.canPaginate(Direction.Backward) || place!.reaches!(next.getEvents());
      // After a gap, what was there stays until the new messages are.
      if (!win.current || (unreadHere() && next.getEvents().length)) win.current = next;
      if (unreadHere() && next.getEvents().some((e) => isVisible(e, room))) {
        setLoading(false);
        render();
      }
      const thread = threadId && room.getThread(threadId);
      // Once it has loaded, the thread says so and everything here starts over with what came.
      if (thread) {
        const whole = loadThread(thread);
        // A few replies may have come in by themselves. They are shown while the rest loads.
        if (next.getEvents().some((e) => isVisible(e, room))) void whole.catch(() => undefined);
        else await whole;
      }
      for (let i = 0; i < 8 && gen === generation.current && !unreadHere(); i++) await next.paginate(Direction.Backward, PAGE);
      // While the SDK still loads a thread, it can be empty or stop short, and that says nothing yet.
      if (gen === generation.current && next.getEvents().length) {
        searching.current = searching.current && !place!.reaches!(next.getEvents()) && !(threadId && room.getThread(threadId)?.initialEventsFetched);
        win.current = next;
      }
      // Nothing gets added while the chat slides in, unless there's nothing to see yet.
      if (next.getEvents().some((e) => isVisible(e, room))) await still.current;
      if (gen !== generation.current) return;
      // The first sync may have delivered only state events; make sure there's something to look at.
      for (let i = 0; i < 4 && next.canPaginate(Direction.Backward); i++) {
        if (next.getEvents().filter((e) => isVisible(e, room)).length >= PAGE / 2) break;
        await next.paginate(Direction.Backward, PAGE);
        if (gen !== generation.current) return;
      }
      // Right after a gap the end of the chat was still empty above, and only now has something to show.
      if (next.getEvents().length) win.current = next;
    } catch (e) {
      if (gen !== generation.current || (win.current === next && next.getEvents().length)) return;
      if (eventId) {
        if (!far) await focus(null);
        throw e;
      }
      setError(e instanceof Error ? e.message : tr`Couldn't load messages`);
    } finally {
      if (gen === generation.current && (!far || win.current)) {
        setLoading(false);
        render();
      }
    }
  };
  /** Opens at the last message that was read, though it isn't on this device. */
  const focusFar = async (ways: NonNullable<ReadPlace["far"]>) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      void focus(null).catch(() => undefined);
    }, PATIENCE);
    for (const way of ways) {
      try {
        const id = await way();
        if (late) return;
        if (!id) continue;
        await focus(id, undefined, true);
        return clearTimeout(timer);
      } catch { /* It may be gone, or the server doesn't know it. The next way may do. */ }
      if (late) return;
    }
    clearTimeout(timer);
    await focus(null);
  };

  useEffect(() => {
    void still.current!.then(() => settle(true));
    if (place?.far && !initialEventId) void focusFar(place.far).catch(() => undefined);
    else void focus(initialEventId, first ?? undefined).catch(() => undefined);
    const set = timelineSet();
    const client = getClient();
    // A gap in sync replaces the live timeline; reattach so new messages keep arriving.
    const onReset = (_room: Room | undefined, changed: EventTimelineSet) => {
      if (changed !== set) return;
      const cur = win.current;
      const last = threadId ? undefined : cur?.getEvents().findLast((e) => e.getId()?.startsWith("$"))?.getId();
      searching.current = !!place?.reaches;
      returning.current = follows.current && atEnd();
      if (!cur || !last) return void focus(null);
      // Someone reading further up stays there.
      if (!returning.current) return render();
      // So many at once that the server left some out. Whoever is looking follows the conversation.
      if (isAppFocused() && caughtUp() && client.getSyncState() === SyncState.Syncing) return void focus(null);
      // After a time without news, go on from the last message that was here.
      void focusFar([async () => last]).catch(() => undefined);
    };
    const emitter = (threadId ? room.getThread(threadId) : room) as Room | null;
    emitter?.on(RoomEvent.TimelineReset, onReset);
    return () => {
      generation.current++;
      emitter?.off(RoomEvent.TimelineReset, onReset);
    };
  }, [room, threadId]);

  const w = win.current;
  const endIndex = w?.getTimelineIndex(Direction.Forward);
  const live = !!w && !!endIndex && endIndex.timeline === timelineSet().getLiveTimeline();
  if (live) w.extend(Direction.Forward, 200);
  if (live) returning.current = false;
  const follows = useRef(live);
  follows.current = live || returning.current;

  const loadOlder = () => {
    const cur = win.current;
    if (!cur || !settled || busy.current.older || !cur.canPaginate(Direction.Backward)) return;
    busy.current.older = true;
    render();
    cur
      .paginate(Direction.Backward, PAGE)
      .catch((e: unknown) => console.warn("Couldn't load older messages", e))
      .finally(() => {
        busy.current.older = false;
        render();
      });
  };
  const loadNewer = () => {
    const cur = win.current;
    // After a gap the newest messages are on their way already. Step by step from the old ones would only get in between.
    if (!cur || returning.current || busy.current.newer || !cur.canPaginate(EventTimeline.FORWARDS)) return;
    busy.current.newer = true;
    cur
      .paginate(Direction.Forward, PAGE)
      .catch((e: unknown) => console.warn("Couldn't load newer messages", e))
      .finally(() => {
        busy.current.newer = false;
        render();
      });
  };

  const events = w ? w.getEvents().filter(Boolean) : [];
  if (live) {
    // The server's copy can be here before our own knows its ID. Both go by the same transaction.
    const known = new Set(events.flatMap((e) => [e.getId(), e.getUnsigned().transaction_id ?? e.getTxnId()]));
    for (const p of room.getPendingEvents()) {
      const inThread = p.threadRootId ?? null;
      if (inThread === threadId && !known.has(p.getId()) && !(p.getTxnId() && known.has(p.getTxnId()))) events.push(p);
    }
  }
  const canLoadOlder = !!w?.canPaginate(Direction.Backward);
  return {
    events,
    loading,
    settled,
    loadingOlder: busy.current.older,
    canLoadOlder,
    canLoadNewer: !!w && !live && w.canPaginate(Direction.Forward),
    live,
    follows: follows.current,
    error,
    loadOlder,
    loadNewer,
    focus,
    tick,
  };
}

/* ---------- grouping ---------- */

export interface MessageItem {
  kind: "message";
  key: string;
  ev: MatrixEvent;
  /** More than one event when consecutive photos are shown as an album. */
  album: MatrixEvent[];
  first: boolean;
  last: boolean;
}
export interface ServiceItem {
  kind: "service";
  key: string;
  ev: MatrixEvent;
  text: string;
}
export interface UnreadItem {
  kind: "unread";
  key: string;
}
export interface Group {
  key: string;
  sender: string;
  items: MessageItem[];
}
export type Block = { kind: "group"; key: string; group: Group } | ServiceItem | UnreadItem;
export interface Day {
  key: string;
  ts: number;
  blocks: Block[];
}

export const stableKey = (ev: MatrixEvent): string =>
  ev.getTxnId() ?? (ev.getUnsigned().transaction_id as string | undefined) ?? ev.getId() ?? String(ev.getTs());

const GROUP_GAP = 2 * 60_000;
const ALBUM_GAP = 15_000;
const isAlbumMedia = (ev: MatrixEvent) => {
  const c = ev.getContent();
  return (c.msgtype === "m.image" || c.msgtype === "m.video") && !c["app.kite.round_video"] && !ev.isRedacted();
};
const isReply = (ev: MatrixEvent) => !!ev.getWireContent()["m.relates_to"]?.["m.in_reply_to"];

/** Arranges raw events the way they're drawn: by day, then by sender, with albums and an unread divider. */
export function buildTimeline(events: MatrixEvent[], room: Room, opts: { unreadAfter: string | null; me: string; albums?: boolean }): Day[] {
  const days: Day[] = [];
  let day: Day | null = null;
  let group: Group | null = null;
  let passedUnread = false;
  let unreadPlaced = false;
  let joins: { item: ServiceItem; names: string[] } | null = null;

  for (const ev of events) {
    const visible = isVisible(ev, room);
    if (visible) {
      const ts = ev.getTs();
      if (!day || day.key !== dayKey(ts)) {
        day = { key: dayKey(ts), ts, blocks: [] };
        // The clock on another server may be off; repeated days still need unique keys.
        if (days.some((d) => d.key === day!.key)) day.key += `-${days.length}`;
        days.push(day);
        group = null;
        joins = null;
      }
      if (passedUnread && !unreadPlaced && ev.getSender() !== opts.me && isMessageLike(ev)) {
        day.blocks.push({ kind: "unread", key: "unread" });
        unreadPlaced = true;
        group = null;
        joins = null;
      }
      if (isMessageLike(ev) || isCallEvent(ev)) {
        joins = null;
        const sender = ev.getSender()!;
        const prev = group?.items.at(-1);
        const prevEv = prev?.album.at(-1);
        const continues = group && group.sender === sender && prevEv && ts - prevEv.getTs() < GROUP_GAP;
        if (
          opts.albums !== false && continues && prev && prevEv && isAlbumMedia(ev) && isAlbumMedia(prev.ev) && !isReply(ev) &&
          prev.album.length < 10 && ts - prevEv.getTs() < ALBUM_GAP && !captionOf(prevEv.getContent())
        ) {
          prev.album.push(ev);
        } else {
          if (!continues) {
            group = { key: stableKey(ev), sender, items: [] };
            day.blocks.push({ kind: "group", key: `g-${group.key}`, group });
          } else if (prev) prev.last = false;
          group!.items.push({ kind: "message", key: stableKey(ev), ev, album: [ev], first: !continues, last: true });
        }
      } else {
        group = null;
        const text = serviceText(ev, room)!;
        const joined = joinedBy(ev, room);
        if (joined && joins) {
          joins.names.push(joined);
          const [a, b] = joins.names;
          joins.item.text = joins.names.length === 2 ? tr`${a} and ${b} joined` : tr`${a}, ${b} and ${joins.names.length - 2} more joined`;
        } else {
          const item: ServiceItem = { kind: "service", key: stableKey(ev), ev, text };
          day.blocks.push(item);
          joins = joined ? { item, names: [joined] } : null;
        }
      }
    }
    if (opts.unreadAfter && ev.getId() === opts.unreadAfter) passedUnread = true;
  }
  return days;
}

/** The photos that were sent together with this one. Each is a message of its own, but people see one. */
export function albumAround(room: Room, id: string): MatrixEvent[] {
  const events = room.getUnfilteredTimelineSet().getTimelineForEvent(id)?.getEvents() ?? [];
  const at = events.findIndex((e) => e.getId() === id);
  if (at < 0 || !isAlbumMedia(events[at]!)) return [];
  for (const day of buildTimeline(events.slice(Math.max(0, at - 30), at + 10), room, { unreadAfter: null, me: room.myUserId })) {
    for (const b of day.blocks) if (b.kind === "group") for (const item of b.group.items) if (item.album.some((e) => e.getId() === id)) return item.album;
  }
  return [];
}

export function useDays(api: TimelineApi, room: Room, unreadAfter: string | null, me: string, threadId: string | null): Day[] {
  const { events, tick } = api;
  const first = events[0]?.getId();
  const last = events.at(-1)?.getId();
  // What an old thread is about may not be on this device with everything around it.
  const [, found] = useReducer((n: number) => n + 1, 0);
  const root = threadId ? events.find((e) => e.getId() === threadId) : undefined;
  const alone = !!root && isAlbumMedia(root) && !room.getUnfilteredTimelineSet().getTimelineForEvent(threadId!);
  useEffect(() => {
    if (alone) void getClient().getEventTimeline(room.getUnfilteredTimelineSet(), threadId!).then(found, () => undefined);
  }, [alone, threadId]);
  return useMemo(() => {
    const album = root ? albumAround(room, threadId!) : [];
    const all = album.length > 1 ? events.flatMap((e) => (e === root || e.getId() === threadId ? album : [e])) : events;
    return buildTimeline(all, room, { unreadAfter, me });
  }, [tick, first, last, events.length, unreadAfter, me, room, threadId, root, alone]);
}
