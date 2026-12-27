import { expect, it } from "vitest";
import { comesBack } from "@/matrix/archive";
import type { Chat } from "@/matrix/rooms";

const chat = (o: Partial<Chat> = {}) => ({ roomId: "!r", kind: "group", membership: "join", archived: true, muted: false, unread: 1, threadUnread: 0, loudThreads: 0, ts: 200, ...o }) as Chat;

it("takes a chat out of the archive for a new message, also in a thread", () => {
  expect(comesBack(chat(), 100)).toBe(true);
  expect(comesBack(chat({ unread: 0, threadUnread: 1 }), 100)).toBe(true);
});
it("leaves it there when it's muted, was already unread, holds only own messages, or another app archived it", () => {
  expect(comesBack(chat({ muted: true }), 100)).toBe(false);
  expect(comesBack(chat(), 200)).toBe(false);
  expect(comesBack(chat({ unread: 0 }), 100)).toBe(false);
  expect(comesBack(chat(), undefined)).toBe(false);
});
