import { expect, it } from "vitest";
import { inboxGroups, nextUnread, recentGroups, settle } from "@/matrix/inbox";
import type { Chat } from "@/matrix/rooms";
import type { ThreadItem } from "@/matrix/threads";

const chat = (roomId: string, o: Partial<Chat> = {}) => ({ roomId, name: roomId, membership: "join", kind: "group", unread: 0, threadUnread: 0, loudThreads: 0, highlight: 0, markedUnread: false, muted: false, archived: false, ts: 0, ...o }) as Chat;
const thread = (roomId: string, id: string, unread: number, ts = 0) => ({ roomId, id, unread, ts }) as ThreadItem;
const ids = (g: ReturnType<typeof inboxGroups>) => g.map((x) => x.chat.roomId);

it("lists people first, then groups by their newest unread message, muted ones last", () => {
  const chats = [
    chat("read"), chat("loud", { unread: 2, ts: 50, muted: true }), chat("old", { unread: 1, ts: 10 }),
    // The chat's last message is old, but someone has just written in one of its threads.
    chat("threads", { threadUnread: 3, ts: 5 }), chat("anna", { kind: "dm", unread: 1, ts: 1 }),
  ];
  const groups = inboxGroups(chats, [thread("threads", "$a", 1, 20), thread("threads", "$b", 2, 40), thread("old", "$read", 0, 99)]);
  expect(ids(groups)).toEqual(["anna", "threads", "old", "loud"]);
  expect(groups[1]).toMatchObject({ main: false, count: 3, elsewhere: 0 });
  expect(groups[2]!.threads).toEqual([]);
});

it("leaves out invitations, spaces and the archive", () => {
  expect(inboxGroups([chat("a", { unread: 1, membership: "invite" }), chat("b", { unread: 1, kind: "space" }), chat("c", { unread: 1, archived: true })], [])).toEqual([]);
});

it("doesn't hide unread replies whose thread hasn't loaded yet", () => {
  expect(inboxGroups([chat("a", { threadUnread: 5 })], [thread("a", "$t", 2)])[0]).toMatchObject({ main: false, elsewhere: 3, count: 5 });
});

it("shows a chat marked as unread by hand", () => {
  expect(inboxGroups([chat("a", { markedUnread: true })], [])[0]).toMatchObject({ main: true, count: 0 });
});

it("keeps the open chat or thread although it has been read", () => {
  expect(ids(inboxGroups([chat("a"), chat("b")], [], "a"))).toEqual(["a"]);
  expect(inboxGroups([chat("a"), chat("b")], [thread("b", "$t", 0)], "$t")[0]!.threads).toHaveLength(1);
});

it("puts new rows on top and doesn't move the others", () => {
  expect(settle(["c", "new", "a", "b"], ["a", "b", "gone", "c"], (x) => x)).toEqual(["new", "a", "b", "c"]);
});

it("lists every open thread and what's unread, and keeps the rest behind Show more", () => {
  const chats = new Map([chat("a"), chat("b"), chat("done")].map((c) => [c.roomId, c]));
  const done = (roomId: string, id: string, unread: number, ts: number) => ({ ...thread(roomId, id, unread, ts), done: { by: "@x:y", ts: 1 } }) as unknown as ThreadItem;
  const open = Array.from({ length: 7 }, (_, i) => thread("a", `$${i}`, 0, 80 - i));
  const all = [thread("b", "$b", 0, 90), done("a", "$read", 0, 85), ...open, done("a", "$new", 1, 5), done("done", "$d", 0, 3), thread("left", "$l", 0, 1)];
  expect(recentGroups(chats, all).map((g) => [g.chat.roomId, g.threads.map((t) => t.id), g.hidden.map((t) => t.id)])).toEqual([
    ["b", ["$b"], []],
    ["a", ["$0", "$1", "$2", "$3", "$4", "$5", "$6", "$new"], ["$read"]],
    ["done", [], ["$d"]],
  ]);
  expect(recentGroups(chats, all, (t) => ["$read", "$d", "$5"].includes(t.id)).flatMap((g) => g.threads.map((t) => t.id))).toEqual(["$read", "$5", "$d"]);
});

it("goes on reading in the same chat first, then down the inbox, and never to what's muted or on the screen", () => {
  const chats = [chat("a", { unread: 1, ts: 9 }), chat("b", { ts: 5, threadUnread: 2 }), chat("quiet", { unread: 4, muted: true, ts: 99 }), chat("anna", { kind: "dm", unread: 1, ts: 1 })];
  const inside = [{ ...thread("b", "$one", 1, 5), level: "chat" }, { ...thread("b", "$two", 1, 4), level: "chat" }, { ...thread("quiet", "$q", 1, 9), level: "chat" }] as ThreadItem[];
  const after = (roomId: string, threadId: string | null = null, c = chats, t = inside) => { const n = nextUnread(c, t, { roomId, threadId }); return n && [n.roomId, n.threadId]; };
  expect(after("a")).toEqual(["anna", null]);
  expect(after("anna")).toEqual(["a", null]);
  expect(after("b", "$one")).toEqual(["b", "$two"]);
  expect(after("b")).toEqual(["b", "$one"]);
  expect(after("a", null, [chats[0]!, chats[2]!], [inside[2]!])).toBeNull();
});
