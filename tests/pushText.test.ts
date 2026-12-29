import { EventEmitter } from "node:events";
import { MatrixEventEvent, type MatrixClient } from "matrix-js-sdk";
import { beforeEach, expect, it, vi } from "vitest";

const kept = vi.hoisted(() => new Map<string, string>());
const forgetCallers = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/config", async (real) => ({ ...(await real<object>()), PUSH_GATEWAY_URL: "https://push.example/_matrix/push/v1/notify" }));
vi.mock("@/platform", async (real) => ({
  ...(await real<object>()),
  platform: "ios",
  systemCalls: { available: true, forget: forgetCallers },
  secureStore: {
    get: async (k: string) => kept.get(k) ?? null,
    set: async (k: string, v: string) => void kept.set(k, v),
    remove: async (k: string) => void kept.delete(k),
    removeAll: async (p: string) => { for (const k of [...kept.keys()]) if (k.startsWith(p)) kept.delete(k); },
  },
}));
import { forgetPushText, mergeKeys, onlyKiteCounts, savePushText, watchPushText } from "@/matrix/pushText";
import { useChats, type Chat } from "@/matrix/rooms";
import { useLock } from "@/lock";
import { DEFAULTS, setSettings } from "@/settings";

const keys = [["!a", "s1", "K1"], ["!a", "s2", "K2"], ["!b", "s1", "K3"]].map(([room_id, session_id, session_key]) => ({ room_id, session_id, session_key }));
const machine = { exportRoomKeys: vi.fn(async (want: (s: object) => boolean) => JSON.stringify(keys.filter((k) => want({ roomId: { toString: () => k.room_id }, sessionId: k.session_id })))) };
const message = (room: string, session: string, o: { failed?: boolean; age?: number } = {}) => ({
  isEncrypted: () => true, isDecryptionFailure: () => !!o.failed, getRoomId: () => room, getWireContent: () => ({ session_id: session }), getTs: () => Date.now() - (o.age ?? 0),
});
let writable = true;
let client: EventEmitter;
beforeEach(() => {
  kept.clear();
  kept.set("kite.session.@me:hs", "{}");
  machine.exportRoomKeys.mockClear();
  setSettings({ ...DEFAULTS });
  useLock.setState({ on: false });
  useChats.setState({ chats: new Map([["!a", { roomId: "!a", name: "Ida", kind: "dm", peerId: "@ida:hs" } as unknown as Chat]]) });
  client = Object.assign(new EventEmitter(), { getUserId: () => "@me:hs", getSafeUserId: () => "@me:hs", getRoom: () => ({ hasEncryptionStateEvent: () => true, maySendMessage: () => writable }), getRooms: () => [], getCrypto: () => ({ olmMachine: machine }) });
});
const read = (k: string) => JSON.parse(kept.get(k) ?? "null") as Record<string, unknown> | null;

it("leaves the names and the keys of current messages for the notification extension", async () => {
  const stop = watchPushText(client as unknown as MatrixClient, "https://hs");
  client.emit(MatrixEventEvent.Decrypted, message("!a", "s1"));
  client.emit(MatrixEventEvent.Decrypted, message("!b", "s1", { age: 30 * 86_400_000 })); // Scrolled back.
  client.emit(MatrixEventEvent.Decrypted, message("!a", "s2", { failed: true }));
  await savePushText();
  expect(read("kite.push")).toMatchObject({ userId: "@me:hs", baseUrl: "https://hs", preview: true, answers: true, chats: { "!a": { name: "Ida", direct: true, encrypted: true } } });
  expect((read("kite.push")!.chats as Record<string, object>)["!a"]).not.toHaveProperty("readOnly");
  writable = false;
  client.emit(MatrixEventEvent.Decrypted, message("!a", "s1"));
  await savePushText();
  expect(read("kite.push")).toMatchObject({ chats: { "!a": { readOnly: true } } });
  writable = true;
  expect(read("kite.keys.!a")).toEqual({ s1: "K1" });
  expect(read("kite.keys.!b")).toBeNull();
  client.emit(MatrixEventEvent.Decrypted, message("!a", "s1"));
  await savePushText();
  expect(machine.exportRoomKeys).toHaveBeenCalledTimes(1);
  client.emit(MatrixEventEvent.Decrypted, message("!a", "s2")); // Its key came late.
  await savePushText();
  expect(read("kite.keys.!a")).toEqual({ s1: "K1", s2: "K2" });
  stop();
});

it("hides the words with a passcode or with previews off, and signing out leaves nothing", async () => {
  const stop = watchPushText(client as unknown as MatrixClient, "https://hs");
  client.emit(MatrixEventEvent.Decrypted, message("!a", "s1"));
  useLock.setState({ on: true });
  await savePushText();
  expect(read("kite.push")).toMatchObject({ preview: false, answers: false });
  useLock.setState({ on: false });
  setSettings({ notifyPreview: false });
  await savePushText();
  expect(read("kite.push")!.preview).toBe(false);
  stop();
  await forgetPushText();
  expect([...kept.keys()]).toEqual(["kite.session.@me:hs"]);
  expect(forgetCallers).toHaveBeenCalledOnce();
});

it("tells the extension what the server doesn't count", async () => {
  const chat = (o: Partial<Chat>) => ({ roomId: "!a", name: "Ida", kind: "dm", membership: "join", unread: 0, heldThreads: 0, ...o }) as unknown as Chat;
  const chats = [
    chat({ unread: 5, markedUnread: true }), chat({ markedUnread: true }), chat({ membership: "invite", unread: 1 }), chat({ heldThreads: 3 }),
    chat({ heldThreads: 9, muted: true }), chat({ heldThreads: 9, archived: true }), chat({ kind: "space", membership: "invite" }),
  ];
  expect(onlyKiteCounts(chats, false)).toBe(5);
  expect(onlyKiteCounts(chats, true)).toBe(14);
  useChats.setState({ chats: new Map([["!a", chat({ heldThreads: 2 })]]) });
  const stop = watchPushText(client as unknown as MatrixClient, "https://hs");
  await savePushText();
  expect(read("kite.push")!.uncounted).toBe(2);
  stop();
});

it("keeps the newest keys of a chat", () => {
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`s${i}`, "k"]));
  const after = Object.keys(mergeKeys(many, { new: "k", s1: "k" }));
  expect(after).toHaveLength(60);
  expect(after.slice(-2)).toEqual(["new", "s1"]);
  expect(after).not.toContain("s0");
});
