/**
 * Searches encrypted chats. It begins with what this device has, and while someone searches it goes further back, all chats at
 * the same pace. What it has read stays on the device, encrypted with a key from the Keychain, so nothing is read twice.
 */
import { Direction, EventType, HTTPError, RoomEvent, type IRoomEvent, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { useEffect, useRef, useState } from "react";
import { sealBytes, unsealBytes } from "@/sealed";
import { getClient } from "./client";
import { deletes, onDeletion } from "./deletions";
import { blockedPeople, isPollStart, plainBody, pollQuestion } from "./events";
import { PLACE, kept, oldestAllowed } from "./offline";
import { roomStore } from "./roomStore";
import { addNewest, addOlder, emptyBook, find, remove, take, textOf, wordsOf, type Book, type Seen } from "./searchBook";

export interface Found { roomId: string; eventId: string; sender: string; text: string; ts: number }

const store = roomStore<Uint8Array>("kite-search");
/** Accounts that have left this device. Nothing may be written for them any more. */
const left = new Set<string>();
export async function forgetSearch(userId: string): Promise<void> {
  left.add(userId);
  await store.forget(userId);
}

const PAGE = 100;
/** A search goes on by itself until it has found this many, or has asked the server this often. */
const ENOUGH = 40;
const PAGES = 24;
const AT_ONCE = 3;
/** For each chat. */
const MOST = 20_000;
const LOCKED = 300;

/* ---------- books ---------- */

interface Shelf { books: Map<string, Book>; /** Chats whose missing keys were tried since the search opened, up to which message. */ tried: Map<string, string | null>; unsaved: Set<string>; doing: Map<string, Promise<unknown>>; users: number }
const shelves = new WeakMap<MatrixClient, Shelf>();
const shelfOf = (client: MatrixClient): Shelf => {
  let s = shelves.get(client);
  if (!s) shelves.set(client, (s = { books: new Map(), tried: new Map(), unsaved: new Set(), doing: new Map(), users: 0 }));
  return s;
};
/** One thing at a time for each chat. */
function inTurn<T>(client: MatrixClient, roomId: string, f: () => Promise<T>): Promise<T> {
  const { doing } = shelfOf(client);
  const next = (doing.get(roomId) ?? Promise.resolve()).catch(() => undefined).then(f);
  doing.set(roomId, next);
  void next.catch(() => undefined).then(() => doing.get(roomId) === next && doing.delete(roomId));
  return next;
}
async function load(client: MatrixClient, roomId: string): Promise<Book | null> {
  const { books } = shelfOf(client);
  const here = books.get(roomId);
  if (here) return here;
  const raw = await store.get(client.getSafeUserId(), roomId);
  // JSON has no Infinity.
  const book = raw ? await unsealBytes(raw).then((t) => JSON.parse(t, (k, v: unknown) => (k === "back" && typeof v !== "number" ? -Infinity : v)) as Book).catch(() => null) : null;
  if (!book) return null;
  // What has expired goes for good, also from a chat where nothing happens any more.
  const limit = oldestAllowed(client.getRoom(roomId)!);
  if (limit && book.entries.some((e) => e.ts < limit)) {
    book.entries = book.entries.filter((e) => e.ts >= limit);
    shelfOf(client).unsaved.add(roomId);
  }
  books.set(roomId, book);
  return book;
}
async function save(client: MatrixClient, room: Room): Promise<void> {
  const { books, unsaved } = shelfOf(client);
  const book = books.get(room.roomId);
  const me = client.getSafeUserId();
  if (!book || !unsaved.delete(room.roomId)) return;
  const limit = oldestAllowed(room);
  if (limit) book.entries = book.entries.filter((e) => e.ts >= limit);
  const sealed = await sealBytes(JSON.stringify(book));
  if (!left.has(me) && room.getMyMembership() === "join") await store.put(me, room.roomId, sealed);
}

/* ---------- reading ---------- */

function seenIn(ev: MatrixEvent): Seen {
  const s: Seen = { id: ev.getId()!, ts: ev.getTs(), by: ev.getSender() ?? "" };
  if (ev.isRedaction()) return { ...s, removes: deletes(ev) };
  // An edit of it may have been read already.
  if (ev.isRedacted()) return { ...s, removes: s.id };
  // As it was written. The SDK puts the newest edit in its place, and the search has to know both.
  const content = ev.getOriginalContent<Record<string, any>>();
  if (ev.isRelation("m.replace")) return { ...s, edits: ev.relationEventId, text: plainBody((content["m.new_content"] as Record<string, unknown> | undefined) ?? {}) };
  if (isPollStart(ev)) return { ...s, text: pollQuestion(ev) };
  return ev.getType() === EventType.RoomMessage && content.msgtype !== "m.key.verification.request" ? { ...s, text: plainBody(content) } : s;
}
/** Decrypts them a few at a time, so that typing and scrolling stay smooth. */
async function read(client: MatrixClient, raw: IRoomEvent[]): Promise<{ seen: Seen[]; locked: IRoomEvent[] }> {
  const mapper = client.getEventMapper({ decrypt: false, preventReEmit: true });
  const seen: Seen[] = [];
  const locked: IRoomEvent[] = [];
  for (let i = 0; i < raw.length; i += 20) {
    const part = raw.slice(i, i + 20).map((e) => mapper(e));
    await Promise.all(part.map((ev) => (ev.getWireType() === EventType.RoomMessageEncrypted && !ev.isRedacted() ? client.decryptEventIfNeeded(ev).catch(() => undefined) : undefined)));
    part.forEach((ev, k) => (ev.isDecryptionFailure() || ev.getType() === EventType.RoomMessageEncrypted) && !ev.isRedacted() ? locked.push(raw[i + k]!) : seen.push(seenIn(ev)));
    await new Promise((r) => setTimeout(r));
  }
  return { seen, locked };
}
const place = (e: IRoomEvent) => ({ id: e.event_id, ts: e.origin_server_ts });

/** What came since last time, and what a key arrived for. */
const catchUp = (client: MatrixClient, room: Room): Promise<void> => inTurn(client, room.roomId, async () => {
  const { books, tried, unsaved } = shelfOf(client);
  const book = (await load(client, room.roomId)) ?? emptyBook();
  // Every letter someone types comes by here.
  if (tried.has(room.roomId) && book.top && book.top === room.getLastLiveEvent()?.getId()) return;
  const here = await kept(client, room.roomId);
  const events = [...(here?.events ?? [])].filter((e) => e.event_id).reverse();
  const at = events.findIndex((e) => e.event_id === book.top);
  const fresh = at < 0 ? events : events.slice(0, at);
  const retry = !tried.has(room.roomId) || fresh.length > 0;
  tried.set(room.roomId, book.top);
  if (fresh.length || (retry && book.locked.length)) {
    const now = await read(client, fresh);
    take(book, now.seen);
    // Only what's left after that. One of them may just have been deleted.
    const late = await read(client, book.locked as IRoomEvent[]);
    take(book, late.seen);
    book.locked = [...now.locked, ...late.locked].slice(0, LOCKED);
    const oldest = events.at(-1);
    if (fresh.length) addNewest(book, events.map(place), here!.token === undefined ? PLACE + oldest!.event_id : here!.token);
    unsaved.add(room.roomId);
  }
  books.set(room.roomId, book);
});

/** Something is missing in what was read, and messages may have been deleted there. */
const hasGap = (book?: Book) => !!book?.below.length;
const finished = (book: Book) => (book.top !== null && book.from === null) || (book.entries.length >= MOST && !hasGap(book));
/** One more page from the server. */
const goBack = (client: MatrixClient, room: Room): Promise<void> => inTurn(client, room.roomId, async () => {
  const { books, unsaved } = shelfOf(client);
  const book = books.get(room.roomId);
  if (!book || finished(book)) return;
  const ask = (from: string | null) => client.createMessagesRequest(room.roomId, from, PAGE, Direction.Backward);
  const page = await ask(book.from).catch((e: unknown) => {
    // Servers may forget such a place. The message at it is still known.
    if (e instanceof HTTPError && e.httpStatus === 400 && book.last && book.from !== PLACE + book.last) return ask(PLACE + book.last);
    throw e;
  });
  const events = page.chunk as IRoomEvent[];
  const { seen, locked } = await read(client, events);
  take(book, seen);
  book.locked = [...book.locked, ...locked].slice(0, LOCKED);
  const on = page.end && page.end !== book.from && events.length ? page.end : null;
  // Nobody gets keys for what was written before they joined, so there's no use in going on.
  const joined = room.getMember(client.getSafeUserId())?.events.member?.getTs() ?? 0;
  const closed = locked.length > 0 && !seen.some((s) => s.text) && events.every((e) => e.origin_server_ts < joined);
  if (book.top === null && events.length) addNewest(book, events.map(place), closed ? null : on);
  else if (book.top === null) Object.assign(book, { top: "", back: -Infinity });
  else addOlder(book, events.map(place), closed ? null : on);
  unsaved.add(room.roomId);
});

/* ---------- searching ---------- */

export interface Progress {
  hits: Found[];
  /** Still reading. */
  busy: boolean;
  /** Everything after this time was searched, in all encrypted chats. Null if it was all of it. */
  back: number | null;
  failed: boolean;
}
const secret = (client: MatrixClient): Room[] => client.getRooms().filter((r) => r.getMyMembership() === "join" && !r.isSpaceRoom() && r.hasEncryptionStateEvent());

function look(client: MatrixClient, words: string[]): Found[] {
  const { books } = shelfOf(client);
  const blocked = blockedPeople();
  const hits: Found[] = [];
  for (const room of secret(client)) {
    const book = books.get(room.roomId);
    if (!book) continue;
    for (const e of find(book, words, oldestAllowed(room))) {
      // Deleted while this device was away. The rest of what happened then comes with the next page.
      if (blocked.has(e.by) || room.findEventById(e.id)?.isRedacted()) continue;
      hits.push({ roomId: room.roomId, eventId: e.id, sender: e.by, text: textOf(e), ts: e.ts });
    }
  }
  return hits.sort((a, b) => b.ts - a.ts);
}
const saveAll = (client: MatrixClient) => Promise.all([...shelfOf(client).unsaved].map((id) => {
  const room = client.getRoom(id);
  return room ? inTurn(client, id, () => save(client, room)).catch((e) => console.warn("Could not keep what was searched", e)) : undefined;
}));

/** Goes on until `goes` says no, there's enough, or it's time to ask whether to go further. */
async function search(client: MatrixClient, words: string[], enough: number, goes: () => boolean, tell: (p: Progress) => void): Promise<void> {
  const { books } = shelfOf(client);
  const rooms = secret(client).sort((a, b) => b.getLastActiveTimestamp() - a.getLastActiveTimestamp());
  const open = () => rooms.flatMap((room) => {
    const book = books.get(room.roomId);
    return book && !finished(book) ? [{ room, back: book.back, gap: hasGap(book) }] : [];
  }).sort((a, b) => b.back - a.back);
  let failed = false;
  const say = (busy: boolean) => {
    if (goes()) tell({ hits: look(client, words), busy, back: open()[0]?.back ?? null, failed });
  };
  let told = 0;
  const now = () => performance.now() - told > 150 && (say(true), (told = performance.now()));
  say(true);
  for (const room of rooms) {
    if (!goes()) return;
    await catchUp(client, room).catch((e) => console.warn("Could not search a chat", e));
    now();
  }
  for (let asked = 0; goes() && asked < PAGES; ) {
    // Gaps are filled in any case. Otherwise something that was deleted meanwhile would still be found.
    const found = look(client, words).length >= enough;
    const next = open().filter((r) => !found || r.gap).slice(0, AT_ONCE);
    if (!next.length) break;
    asked += next.length;
    const done = await Promise.allSettled(next.map(({ room }) => goBack(client, room)));
    if (done.some((d) => d.status === "rejected")) {
      failed = true;
      break;
    }
    now();
  }
  say(false);
  await saveAll(client);
}

/** What encrypted chats have for these words, more and more of it while the search is open. */
export function useEncryptedSearch(q: string): Progress & { more: () => void } {
  const client = getClient();
  const [now, setNow] = useState<Progress>({ hits: [], busy: false, back: null, failed: false });
  const turn = useRef(0);
  const run = (enough: number) => {
    const mine = ++turn.current;
    const words = wordsOf(q);
    if (q.length < 2) return setNow({ hits: [], busy: false, back: null, failed: false });
    void search(client, words, enough, () => mine === turn.current, setNow).catch((e) => console.warn("The search stopped", e));
  };
  useEffect(() => run(ENOUGH), [q]);
  useEffect(() => {
    const shelf = shelfOf(client);
    shelf.users++;
    return () => {
      turn.current++;
      // The words don't stay in memory longer than someone searches.
      if (!--shelf.users) void saveAll(client).then(() => shelf.users || (shelf.books.clear(), shelf.tried.clear()));
    };
  }, []);
  return { ...now, more: () => run(now.hits.length + ENOUGH) };
}

/** Deleted messages go from here, too, and so do chats someone has left. */
export function watchSearch(client: MatrixClient): () => void {
  const me = client.getSafeUserId();
  left.delete(me);
  const offDeletion = onDeletion(client, (roomId, id) => {
    const room = client.getRoom(roomId);
    if (!room?.hasEncryptionStateEvent()) return;
    void inTurn(client, room.roomId, async () => {
      const { books, unsaved, users } = shelfOf(client);
      const book = await load(client, room.roomId);
      if (book && remove(book, id)) (unsaved.add(room.roomId), await save(client, room));
      if (!users) books.delete(room.roomId);
    }).catch((e) => console.warn("Could not forget a deleted message", e));
  });
  const onGone = (room: Room, membership: string) => {
    if (membership === "join") return;
    void inTurn(client, room.roomId, async () => {
      shelfOf(client).books.delete(room.roomId);
      await store.forget(me, room.roomId);
    }).catch(() => undefined);
  };
  client.on(RoomEvent.MyMembership, onGone);
  return () => {
    offDeletion();
    client.off(RoomEvent.MyMembership, onGone);
  };
}
