/**
 * Walks a room's history backwards, decrypting as it goes.
 * Servers can't search or filter encrypted rooms, so in-chat search and shared media both read from here.
 * Nothing decrypted is written to disk.
 */
import { Direction, EventType, type MatrixEvent, type Room } from "matrix-js-sdk";
import { useEffect, useReducer, useRef } from "react";
import { getClient } from "./client";

export class HistoryCrawler {
  readonly events: MatrixEvent[] = [];
  private token: string | null = null;
  private seen = new Set<string>();
  private running: Promise<void> | null = null;
  done = false;

  constructor(readonly room: Room) {
    const live = room.getLiveTimeline();
    for (const ev of [...live.getEvents()].reverse()) this.push(ev);
    this.token = live.getPaginationToken(Direction.Backward);
    if (!this.token) this.done = true;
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
    const page = res.chunk.map((raw) => mapper(raw));
    await Promise.all(page.map((ev) => (ev.getWireType() === EventType.RoomMessageEncrypted ? client.decryptEventIfNeeded(ev).catch(() => undefined) : undefined)));
    page.forEach((ev) => this.push(ev));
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
      while (gen === generation.current && !c.done && c.events.filter(filter).length < want.current) {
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
