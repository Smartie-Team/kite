/**
 * Walks a room's history backwards, decrypting as it goes.
 * Servers can't search or filter encrypted rooms, so in-chat search and shared media both read from here.
 * Nothing decrypted is written to disk here. The search over all chats keeps what it has read, sealed, see searchIndex.ts.
 */
import { Direction, EventType, type MatrixEvent, type Room } from "matrix-js-sdk";
import { useEffect, useReducer, useRef } from "react";
import { getClient } from "./client";

export class HistoryCrawler {
  readonly events: MatrixEvent[] = [];
  private token: string | null = null;
  private seen = new Set<string>();
  private running: Promise<void> | null = null;
  /** Whether the newest page came. Until then something written in a thread may be missing. */
  begun = false;
  done = false;

  constructor(readonly room: Room) {
    // Replies in threads aren't among the chat's own messages. The server has all of it in one line, so read from its end.
    for (const ev of [...room.getLiveTimeline().getEvents(), ...room.getThreads().flatMap((t) => t.liveTimeline.getEvents())]) this.push(ev);
    this.sort();
  }
  private sort(): void {
    this.events.sort((x, y) => y.getTs() - x.getTs());
  }
  private push(ev: MatrixEvent): void {
    const id = ev.getId();
    if (!id || this.seen.has(id)) return;
    this.seen.add(id);
    this.events.push(ev);
  }
  /** Loads one more page. Concurrent calls share the request. */
  more(): Promise<void> {
    if (this.done) return Promise.resolve();
    this.running ??= this.load().finally(() => (this.running = null));
    return this.running;
  }
  private async load(): Promise<void> {
    const client = getClient();
    const res = await client.createMessagesRequest(this.room.roomId, this.token, 100, Direction.Backward);
    const mapper = client.getEventMapper({ decrypt: false, preventReEmit: true });
    // What's here already has its edits, and needn't be decrypted again.
    const page = res.chunk.filter((raw) => !this.seen.has(raw.event_id)).map((raw) => mapper(raw));
    await Promise.all(page.map((ev) => (ev.getWireType() === EventType.RoomMessageEncrypted ? client.decryptEventIfNeeded(ev).catch(() => undefined) : undefined)));
    page.forEach((ev) => this.push(ev));
    this.sort();
    this.begun = true;
    if (!res.end || res.end === this.token || !res.chunk.length) this.done = true;
    this.token = res.end ?? null;
  }
}

/**
 * Collects events matching a filter, crawling until `want` are found or history runs out.
 * `loadMore` raises the target.
 */
export function useHistory(room: Room | null, filter: (ev: MatrixEvent) => boolean, deps: unknown[], pageSize = 40) {
  const crawler = useRef<HistoryCrawler | null>(null);
  const want = useRef(pageSize);
  const [, render] = useReducer((n: number) => n + 1, 0);
  const loading = useRef(false);
  const generation = useRef(0);

  if (room && crawler.current?.room !== room) crawler.current = new HistoryCrawler(room);

  const run = async () => {
    const c = crawler.current;
    if (!c) return;
    const gen = ++generation.current;
    loading.current = true;
    render();
    try {
      while (gen === generation.current && !c.done && (!c.begun || c.events.filter(filter).length < want.current)) {
        await c.more();
        if (gen === generation.current) render();
      }
    } catch (e) {
      console.warn("History load failed", e);
    }
    if (gen === generation.current) {
      loading.current = false;
      render();
    }
  };
  useEffect(() => {
    want.current = pageSize;
    void run();
    return () => void generation.current++;
  }, [room, ...deps]);

  const c = crawler.current;
  return {
    events: c ? c.events.filter((ev) => !ev.isRedacted() && filter(ev)) : [],
    /** What was read so far, for looking at it another way. */
    read: c?.events ?? [],
    loading: loading.current,
    done: c?.done ?? true,
    scanned: c?.events.length ?? 0,
    loadMore: () => {
      if (loading.current || c?.done) return;
      want.current += pageSize;
      void run();
    },
  };
}
