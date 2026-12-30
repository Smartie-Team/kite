/**
 * A small world with a known truth. People write, edit, delete and read on the server, and this keeps track of what someone
 * should see. Kite is then compared with it. The idea is from Telegram's TruthServer tests: the app may take any way it likes,
 * but once everything is quiet it has to show exactly what's true.
 */
import { expect, type Page } from "@playwright/test";
import { PASSWORD, uniqueName } from "./helpers";

type Json = Record<string, any>;
export interface Person { id: string; name: string; token: string }
export interface Said { id: string; by: string; body: string; thread: string | null; deleted: boolean; mention: boolean; ts: number }
/** What a row in the chat list says. */
export interface Row { name: string; preview: string; unread: number; threads: number; mentioned: boolean }

/** The same numbers in the same order for the same seed. */
export function dice(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, pick: <T>(list: readonly T[]): T => list[below(list.length)]!, chance: (p: number) => next() < p };
}
export type Dice = ReturnType<typeof dice>;

export class Room {
  /** Up to which message this person has read, in the chat ("main") and in each thread. */
  read = new Map<string, string>();
  /**
   * Kite started again and hasn't loaded what it missed here. What was deleted meanwhile is in the server's number, and
   * nobody could tell without loading the chat.
   */
  gap = false;
  constructor(readonly id: string, readonly name: string, readonly direct: boolean) {}
}

export class World {
  rooms: Room[] = [];
  private n = 0;
  /** Which thread each reply was written in. The server forgets it when a reply is deleted. */
  private threads = new Map<string, string>();
  private constructor(readonly server: string, readonly me: Person, readonly others: Person[]) {}

  static async create(server: string, myName: string): Promise<World> {
    const post = (path: string, body: object) => ask(server, "POST", path, null, body);
    const others: Person[] = [];
    for (const who of ["ann", "bob"]) {
      const r = await post("/register", { username: uniqueName(who), password: PASSWORD, auth: { type: "m.login.dummy" } });
      // Names that aren't in the address, so that nobody mistakes one for the other. Tuwunel gives new ones a heart.
      await ask(server, "PUT", `/profile/${enc(r.user_id)}/displayname`, r.access_token, { displayname: `${who === "ann" ? "Ann Aster" : "Bob Birch"} ${uniqueName("n").slice(-4)}` });
      const { displayname } = await ask(server, "GET", `/profile/${enc(r.user_id)}`, r.access_token);
      others.push({ id: r.user_id, name: displayname, token: r.access_token });
    }
    // The same person on another device, which reads and writes too.
    const r = await post("/login", { type: "m.login.password", identifier: { type: "m.id.user", user: myName }, password: PASSWORD, initial_device_display_name: "Old phone" });
    return new World(server, { id: r.user_id, name: myName, token: r.access_token }, others);
  }
  call = (method: string, path: string, who: Person, body?: object) => ask(this.server, method, path, who.token, body);

  async addRoom(name: string, direct = false): Promise<Room> {
    const [ann, bob] = this.others as [Person, Person];
    const people = direct ? [this.me] : [this.me, bob];
    const { room_id } = await this.call("POST", "/createRoom", ann, { ...(direct ? { is_direct: true } : { name }), preset: "trusted_private_chat", invite: people.map((p) => p.id) });
    const room = new Room(room_id, direct ? ann.name : name, direct);
    if (direct) await this.call("PUT", `/user/${enc(this.me.id)}/account_data/m.direct`, this.me, { [ann.id]: [room_id] });
    for (const p of people) await this.call("POST", `/rooms/${enc(room_id)}/join`, p, {});
    this.rooms.push(room);
    return room;
  }

  /* ---------- what people do ---------- */

  async say(room: Room, by: Person, body: string, { thread = null as string | null, mention = false, replyTo = "" } = {}): Promise<string> {
    const content = {
      msgtype: "m.text", body, "m.mentions": mention ? { user_ids: [this.me.id] } : {},
      ...(thread ? { "m.relates_to": { rel_type: "m.thread", event_id: thread } } : replyTo ? { "m.relates_to": { "m.in_reply_to": { event_id: replyTo } } } : {}),
    };
    const { event_id } = await this.call("PUT", `/rooms/${enc(room.id)}/send/m.room.message/w${Date.now()}${this.n++}`, by, content);
    if (thread) this.threads.set(event_id, thread);
    if (by === this.me) room.read.set(thread ?? "main", event_id);
    return event_id;
  }
  edit = (room: Room, m: Said, body: string) => this.call("PUT", `/rooms/${enc(room.id)}/send/m.room.message/w${Date.now()}${this.n++}`, this.author(m),
    { msgtype: "m.text", body: `* ${body}`, "m.mentions": {}, "m.new_content": { msgtype: "m.text", body, "m.mentions": m.mention ? { user_ids: [this.me.id] } : {} }, "m.relates_to": { rel_type: "m.replace", event_id: m.id } });
  react = (room: Room, by: Person, m: Said, key: string) => this.call("PUT", `/rooms/${enc(room.id)}/send/m.reaction/w${Date.now()}${this.n++}`, by, { "m.relates_to": { rel_type: "m.annotation", event_id: m.id, key } });
  remove = (room: Room, m: Said) => this.call("PUT", `/rooms/${enc(room.id)}/redact/${enc(m.id)}/w${Date.now()}${this.n++}`, this.author(m), {});
  private author = (m: Said) => [this.me, ...this.others].find((p) => p.id === m.by)!;
  /** This person reads up to there on the other device. */
  async readElsewhere(room: Room, m: Pick<Said, "id" | "thread">): Promise<void> {
    await this.call("POST", `/rooms/${enc(room.id)}/receipt/m.read/${enc(m.id)}`, this.me, { thread_id: m.thread ?? "main" });
    room.read.set(m.thread ?? "main", m.id);
  }

  /** The model only: everything up to there is read, in the chat and in its threads. */
  async allRead(room: Room, upTo?: string): Promise<void> {
    const said = await this.said(room);
    const known = upTo ? said.slice(0, said.findIndex((m) => m.id === upTo) + 1) : said;
    for (const m of known) {
      const place = m.thread ?? "main";
      const now = said.findIndex((x) => x.id === room.read.get(place));
      if (said.indexOf(m) > now) room.read.set(place, m.id);
    }
  }
  /** An older app on the other device says how far it has read without naming a thread. That counts for all of them. */
  async readAllElsewhere(room: Room, upTo: string): Promise<void> {
    await this.call("POST", `/rooms/${enc(room.id)}/receipt/m.read/${enc(upTo)}`, this.me, {});
    await this.allRead(room, upTo);
  }

  /* ---------- what is true ---------- */

  /** Everything that was said, the oldest first, as the server has it now. */
  async said(room: Room): Promise<Said[]> {
    const events: Json[] = [];
    for (let from = ""; ; ) {
      const page = await this.call("GET", `/rooms/${enc(room.id)}/messages?dir=b&limit=100${from && `&from=${enc(from)}`}`, this.others[0]!);
      events.unshift(...(page.chunk as Json[]).toReversed());
      if (!page.end || !page.chunk.length) break;
      from = page.end;
    }
    const said = new Map<string, Said>();
    for (const e of events) {
      if (e.type !== "m.room.message") continue;
      const rel = e.content["m.relates_to"] ?? {};
      if (rel.rel_type === "m.replace") {
        const m = said.get(rel.event_id);
        if (m) m.body = e.content["m.new_content"].body;
        continue;
      }
      if (rel.rel_type === "m.thread") this.threads.set(e.event_id, rel.event_id);
      const deleted = !!e.unsigned?.redacted_because || !e.content.body;
      said.set(e.event_id, { id: e.event_id, by: e.sender, body: e.content.body ?? "", thread: this.threads.get(e.event_id) ?? null, deleted, mention: !!e.content["m.mentions"]?.user_ids?.includes(this.me.id), ts: e.origin_server_ts });
    }
    return [...said.values()];
  }
  /** What of it this person hasn't read, in the chat itself ("main") or in one thread. */
  unread(room: Room, said: Said[], place: string, deleted = false): Said[] {
    const here = said.filter((m) => (m.thread ?? "main") === place);
    const mine = here.findLastIndex((m) => m.by === this.me.id);
    const read = here.findIndex((m) => m.id === room.read.get(place));
    return here.slice(Math.max(mine, read) + 1).filter((m) => deleted || !m.deleted);
  }
  /** For the report of a failure: what the server itself counts for this person. */
  async counts(): Promise<string> {
    const filter = JSON.stringify({ room: { timeline: { limit: 1, unread_thread_notifications: true } } });
    const { rooms } = await this.call("GET", `/sync?timeout=0&filter=${enc(filter)}`, this.me);
    return this.rooms.map((r) => `${r.name}: ${JSON.stringify([rooms.join[r.id]?.unread_notifications, rooms.join[r.id]?.unread_thread_notifications])}`).join("\n");
  }
  /** For chats with a gap: what's unread there with everything that was deleted since. */
  async withDeleted(): Promise<Map<string, { unread: number; mentioned: boolean }>> {
    const gaps = await Promise.all(this.rooms.filter((r) => r.gap).map(async (room) => {
      const main = this.unread(room, await this.said(room), "main", true);
      return [room.name, { unread: main.length, mentioned: main.some((m) => m.deleted) }] as const;
    }));
    return new Map(gaps);
  }
  /** What the chat list should say, the newest chat first. */
  async rows(): Promise<Row[]> {
    const all = await Promise.all(this.rooms.map(async (room) => {
      const said = await this.said(room);
      const last = said.filter((m) => !m.deleted).toSorted((a, b) => a.ts - b.ts).at(-1);
      const main = this.unread(room, said, "main");
      const threads = [...new Set(said.flatMap((m) => m.thread ?? []))].flatMap((id) => this.unread(room, said, id));
      const by = last && (last.by === this.me.id ? "You" : this.others.find((p) => p.id === last.by)!.name);
      const row: Row = { name: room.name, preview: last ? (room.direct ? last.body : `${by}: ${last.body}`) : "", unread: main.length, threads: threads.length, mentioned: !room.direct && [...main, ...threads].some((m) => m.mention) };
      return { row, ts: last?.ts ?? 0 };
    }));
    return all.sort((a, b) => b.ts - a.ts).map((r) => r.row);
  }
}
const enc = encodeURIComponent;
async function ask(server: string, method: string, path: string, token: string | null, body?: object): Promise<Json> {
  const res = await fetch(`http://${server}/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  expect(res.ok, `${method} ${path}: ${res.status}`).toBe(true);
  return (await res.json()) as Json;
}

/* ---------- what Kite shows ---------- */

export const rowsOf = (page: Page): Promise<Row[]> => page.locator(".chat-row:visible").evaluateAll((rows) => rows.map((r) => {
  const number = (el: Element | null) => (el ? parseInt(el.getAttribute("aria-label") ?? "", 10) || 0 : 0);
  return {
    name: r.querySelector("b")!.textContent!, preview: r.querySelector(".preview")!.textContent!,
    unread: number(r.querySelector(".badge:not(.at):not(.thread-badge)")), threads: number(r.querySelector(".thread-badge")), mentioned: !!r.querySelector(".badge.at"),
  };
}));
/** Once everything is quiet, the chat list has to say what's true, and to go on saying it. */
export async function expectTruth(page: Page, world: World, why: string, timeout = 20_000): Promise<void> {
  const want = await world.rows();
  const atMost = await world.withDeleted();
  const rowsNow = async () => (await rowsOf(page)).map((r) => {
    const [least, most] = [want.find((w) => w.name === r.name), atMost.get(r.name)];
    if (!least || !most) return r;
    // Tuwunel's count starts again after a reaction from another device, and in a gap there's nothing else to go by.
    // https://github.com/matrix-construct/tuwunel/issues/783
    const fewer = world.server !== "localhost:8008" && r.unread > 0 && r.unread < least.unread;
    return { ...r, unread: fewer || (r.unread > least.unread && r.unread <= most.unread) ? least.unread : r.unread, mentioned: r.mentioned && most.mentioned ? least.mentioned : r.mentioned };
  });
  await expect.poll(rowsNow, { message: why, timeout, intervals: [100, 250, 500] }).toEqual(want).catch(async (e: Error) => {
    e.message += `\nThe server counts\n${await world.counts()}`;
    throw e;
  });
  await page.waitForTimeout(700);
  expect(await rowsNow(), `${why}, a moment later`).toEqual(want);
}
/** The messages in a chat or a thread, from the first to the last one that's shown. */
export const messagesIn = (page: Page, pane: string): Promise<{ id: string; text: string }[]> =>
  page.locator(`${pane} .message[data-id]`).evaluateAll((all) => all.map((m) => ({ id: m.getAttribute("data-id")!, text: m.querySelector(".rich, .text, .bubble")!.textContent! })));
/** While the connection is gone the SDK gives up on threads it was loading, and says so to nobody. Kite tries again later. */
export function mayLoseConnection(page: Page): void {
  page.removeAllListeners("pageerror");
  page.on("pageerror", (e) => {
    // WebKit doesn't tell the name.
    if (e.name !== "ConnectionError" && !/fetch failed/.test(e.message)) throw e;
  });
}
