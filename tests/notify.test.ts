import { EventEmitter } from "node:events";
import { MatrixEvent, NotificationCountType, RoomEvent, SyncState, type MatrixClient, type Room } from "matrix-js-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const p = vi.hoisted(() => ({ focused: false, ding: vi.fn(), badge: vi.fn(async () => undefined), show: vi.fn(async () => undefined), clear: vi.fn(async () => undefined), back: () => undefined as void }));
vi.mock("@/platform", async (real) => ({
  ...(await real<object>()),
  isAppFocused: () => p.focused,
  setBadge: p.badge,
  notifications: { show: p.show, clear: p.clear },
  onReturn: (cb: () => void) => ((p.back = cb), () => undefined),
}));
vi.mock("@/sounds", () => ({ playNotification: p.ding }));
import { badgeCount, clearReadNotifications, watchNotifications } from "@/matrix/notify";
import { useChats, type Chat } from "@/matrix/rooms";
import { useLock, useLocked } from "@/lock";
import { DEFAULTS, setSettings } from "@/settings";
import { useUi } from "@/ui/store";

const chat = (o: Partial<Chat> = {}) => ({ roomId: "!r", name: "Garden", kind: "group", unread: 0, threadUnread: 0, loudThreads: 0, highlight: 0, markedUnread: false, muted: false, archived: false, ...o }) as Chat;
const put = (...list: Chat[]) => useChats.setState({ chats: new Map(list.map((c) => [c.roomId, c])) });
let unread = 0;
let writable = true;
const room = { roomId: "!r", name: "Garden", getMember: () => null, getUnreadNotificationCount: (_: NotificationCountType) => unread, maySendMessage: () => writable } as unknown as Room;
let state = SyncState.Syncing;
let quiet = false;
let client: EventEmitter;
let stop: () => void;
let n = 0;
const arrive = (text = "Hello", o: { sender?: string; age?: number } = {}) => {
  unread++;
  const ev = new MatrixEvent({ type: "m.room.message", event_id: `$n${n++}`, sender: o.sender ?? "@ida:hs", room_id: "!r", origin_server_ts: Date.now() - (o.age ?? 0), content: { msgtype: "m.text", body: text }, unsigned: { age: o.age ?? 0 } });
  client.emit(RoomEvent.Timeline, ev, room, false, false, { liveEvent: true });
};
const shown = () => p.show.mock.calls.map((c) => (c as unknown as [{ title: string; body: string }])[0]);

beforeEach(() => {
  vi.useFakeTimers();
  [p.show, p.clear, p.badge, p.ding].forEach((f) => f.mockClear());
  Object.assign(p, { focused: false });
  [unread, state, quiet] = [0, SyncState.Syncing, false];
  setSettings(DEFAULTS);
  useLocked.setState({ locked: false });
  useUi.setState({ roomId: null });
  put(chat());
  client = Object.assign(new EventEmitter(), { getUserId: () => "@me:hs", getSafeUserId: () => "@me:hs", getSyncState: () => state, getPushActionsForEvent: () => ({ notify: !quiet }), getRoom: () => room });
  stop = watchNotifications(client as unknown as MatrixClient);
});
afterEach(() => (stop(), vi.useRealTimers()));

describe("a notification", () => {
  it("names the chat, the person and the message", () => {
    arrive("Soup is ready");
    expect(shown()).toMatchObject([{ title: "Garden", body: expect.stringMatching(/ida.*: Soup is ready/) }]);
  });
  it("can be answered, unless one may not write there or a passcode guards the app", () => {
    arrive();
    writable = false;
    arrive();
    writable = true;
    useLock.setState({ on: true });
    arrive();
    useLock.setState({ on: false });
    expect(shown().map((s) => (s as { answer?: string }).answer)).toEqual(["reply", "read", undefined]);
  });
  it("stays away for own messages, old ones, muted chats and the chat on screen", () => {
    arrive("mine", { sender: "@me:hs" });
    arrive("old", { age: 60_000 });
    quiet = true;
    arrive("muted");
    quiet = false;
    p.focused = true;
    useUi.setState({ roomId: "!r" });
    arrive("seen");
    expect(shown()).toEqual([]);
  });
  it("makes a sound for news only, not for what waited until the app was opened", () => {
    p.focused = true;
    arrive("right after the start");
    vi.advanceTimersByTime(6000);
    arrive("news");
    expect(p.ding).toHaveBeenCalledTimes(1);
    arrive("written a while ago", { age: 20_000 });
    p.back();
    arrive("right after coming back");
    expect(p.ding).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(6000);
    arrive("more news");
    expect(p.ding).toHaveBeenCalledTimes(2);
  });
  it("hides the text while the passcode lock is on, or if the person wants it hidden", () => {
    useLocked.setState({ locked: true });
    arrive("Secret");
    useLocked.setState({ locked: false });
    setSettings({ notifyPreview: false });
    arrive("Secret");
    expect(shown()).toHaveLength(2);
    expect(JSON.stringify(shown())).not.toMatch(/Secret|Garden|ida/);
  });
  it("comes once per chat after a long time without a connection", () => {
    state = SyncState.Catchup;
    arrive("one"), arrive("two"), arrive("three");
    vi.advanceTimersByTime(1000);
    expect(shown()).toHaveLength(1);
  });
  it("doesn't come if the chat was read in the meantime", () => {
    state = SyncState.Catchup;
    arrive("read on the laptop");
    unread = 0;
    vi.advanceTimersByTime(1000);
    expect(shown()).toEqual([]);
  });
  it("goes away once its chat is read, and only then", () => {
    put(chat({ unread: 2 }), chat({ roomId: "!other", unread: 1 }));
    p.clear.mockClear();
    put(chat({ unread: 1 }), chat({ roomId: "!other", unread: 1 }));
    expect(p.clear.mock.calls.flat(2)).toEqual([]);
    put(chat({ unread: 0 }), chat({ roomId: "!other", unread: 1 }));
    expect(p.clear.mock.calls.flat(2)).toEqual(["!r"]);
  });
  it("goes away for chats read on another device, after the server has answered", () => {
    put(chat(), chat({ roomId: "!other", unread: 1 }));
    p.back();
    p.clear.mockClear();
    vi.advanceTimersByTime(3000);
    expect(p.clear).not.toHaveBeenCalled();
    client.emit("sync", SyncState.Syncing);
    vi.advanceTimersByTime(1000);
    expect(p.clear.mock.calls.flat(2)).toEqual(["!r"]);
  });
});

describe("the number on the app icon", () => {
  it("adds up chats, threads and chats marked unread", () => {
    expect(badgeCount([chat({ unread: 2, threadUnread: 1 }), chat({ markedUnread: true }), chat()], false)).toBe(4);
  });
  it("leaves out archived chats, and counts only mentions in muted ones", () => {
    const list = [chat({ unread: 9, archived: true }), chat({ unread: 50, highlight: 1, muted: true }), chat({ unread: 7, muted: true })];
    expect(badgeCount(list, false)).toBe(1);
    expect(badgeCount(list, true)).toBe(57);
  });
});

it("takes back notifications of chats that were read elsewhere while the app slept", () => {
  state = SyncState.Syncing;
  put(chat(), chat({ roomId: "!s", unread: 2 }), chat({ roomId: "!t", threadUnread: 1 }));
  const fake = Object.assign(new EventEmitter(), { getUserId: () => "@me:hs", getSafeUserId: () => "@me:hs", getSyncState: () => state });
  const off = watchNotifications(fake as unknown as MatrixClient);
  p.clear.mockClear();
  clearReadNotifications();
  expect(p.clear).toHaveBeenCalledWith(["!r"]);
  off();
  clearReadNotifications();
  expect(p.clear).toHaveBeenCalledTimes(1);
});
