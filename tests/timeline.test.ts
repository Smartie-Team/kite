import { MatrixEvent, type Room } from "matrix-js-sdk";
import { describe, expect, it, vi } from "vitest";
import { buildTimeline } from "@/features/chat/timelineModel";
import { inFolder, newFolder } from "@/matrix/folders";
import type { Chat } from "@/matrix/rooms";

const T = new Date(2026, 5, 10, 12).getTime();
let n = 0;
const msg = (sender: string, ts: number, content: object = { msgtype: "m.text", body: "x" }) =>
  new MatrixEvent({ type: "m.room.message", event_id: `$${n++}`, sender, origin_server_ts: ts, room_id: "!r", content });
const room = { getMember: () => null, roomId: "!r", currentState: { getStateEvents: () => null }, getThread: () => null } as unknown as Room;
const build = (events: MatrixEvent[], unreadAfter: string | null = null) => buildTimeline(events, room, { unreadAfter, me: "@me:hs" });
const groups = (events: MatrixEvent[]) => build(events).flatMap((d) => d.blocks).flatMap((b) => (b.kind === "group" ? [b.group] : []));
const photo = { msgtype: "m.image", body: "a.png", url: "mxc://hs/a", info: { w: 4, h: 3, mimetype: "image/png" } };

describe("buildTimeline", () => {
  it("starts a new day at midnight", () => expect(build([msg("@a:hs", T), msg("@a:hs", T + 86_400_000)])).toHaveLength(2));
  it("groups one person's messages in a row", () => expect(groups([msg("@a:hs", T), msg("@a:hs", T + 1000), msg("@b:hs", T + 2000)]).map((g) => g.items.length)).toEqual([2, 1]));
  it("merges photos sent together into an album", () => {
    const [g] = groups([msg("@a:hs", T, photo), msg("@a:hs", T + 500, photo), msg("@a:hs", T + 900, photo)]);
    expect(g!.items).toHaveLength(1);
    expect(g!.items[0]!.album).toHaveLength(3);
  });
  it.each(["en", "uk"])("shows people who came in one after another as one line, in %s", async (lang) => {
    vi.resetModules();
    vi.stubGlobal("navigator", { ...navigator, language: lang, languages: [lang], userAgent: "" });
    const { buildTimeline } = await import("@/features/chat/timelineModel");
    const { MatrixEvent } = await import("matrix-js-sdk");
    const join = (name: string) => new MatrixEvent({ type: "m.room.member", state_key: `@${name}:hs`, event_id: `$${n++}`, sender: `@${name}:hs`, origin_server_ts: T, room_id: "!r", content: { membership: "join", displayname: name } });
    const lines = buildTimeline(["Ann", "Bo", "Cy", "Di"].map(join), room, { unreadAfter: null, me: "@me:hs" }).flatMap((d) => d.blocks).flatMap((b) => (b.kind === "service" ? [b.text] : []));
    vi.unstubAllGlobals();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Ann, Bo");
    expect(lines[0]).toMatch(lang === "uk" ? /2 .*[а-яії]/ : /2 more joined/);
  });
  it("puts the unread line after the last read message", () => {
    const events = [msg("@a:hs", T), msg("@a:hs", T + 1000)];
    expect(build(events, events[0]!.getId()!)[0]!.blocks.map((b) => b.kind)).toEqual(["group", "unread", "group"]);
  });
});

describe("inFolder", () => {
  const chat = (o: Partial<Chat>) => ({ roomId: "!r", kind: "group", muted: false, unread: 0, markedUnread: false, membership: "join", archived: false, ...o }) as Chat;
  it("lets an exclusion win and an inclusion override filters", () => {
    expect(inFolder({ ...newFolder(), types: ["groups"], exclude: ["!r"] }, chat({}))).toBe(false);
    expect(inFolder({ ...newFolder(), excludeMuted: true, include: ["!r"] }, chat({ muted: true }))).toBe(true);
  });
});
