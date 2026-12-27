import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { atOnce, withHopes } from "@/matrix/hopes";
import type { Chat } from "@/matrix/rooms";

const chat = (o: Partial<Chat> = {}) => ({ roomId: "!r", pinned: false, muted: false, unread: 3, markedUnread: false, ts: 100, ...o }) as Chat;
let n = 0;
let id = "";
beforeEach(() => (vi.useFakeTimers(), (id = `!${n++}`)));
afterEach(() => vi.useRealTimers());
function answer() {
  let ok!: () => void, no!: (e: Error) => void;
  const p = new Promise<void>((a, b) => ((ok = a), (no = b)));
  return { run: () => p, ok, no };
}

describe("a change someone just made to a chat", () => {
  it("shows at once and stays between the server's answer and the next sync", async () => {
    const a = answer();
    const done = atOnce(id, { pinned: true }, a.run);
    expect(withHopes(chat(), id)?.pinned).toBe(true);
    a.ok();
    await done;
    expect(withHopes(chat(), id)?.pinned).toBe(true);
  });
  it("goes back when the server refuses", async () => {
    const a = answer();
    const done = atOnce(id, { pinned: true }, a.run);
    a.no(new Error("no"));
    await expect(done).rejects.toThrow("no");
    expect(withHopes(chat(), id)?.pinned).toBe(false);
  });
  it("brings back a chat that couldn't be left", async () => {
    const a = answer();
    const done = atOnce(id, null, a.run);
    expect(withHopes(chat(), id)).toBeNull();
    a.no(new Error("no"));
    await expect(done).rejects.toThrow();
    expect(withHopes(chat(), id)).not.toBeNull();
  });
  it("gives way to another device once sync has caught up", async () => {
    await atOnce(id, { pinned: true }, async () => undefined);
    expect(withHopes(chat({ pinned: true }), id)?.pinned).toBe(true);
    expect(withHopes(chat({ pinned: false }), id)?.pinned).toBe(false);
  });
  it("doesn't outlive a server that says yes and then changes nothing", async () => {
    await atOnce(id, { muted: true }, async () => undefined);
    vi.advanceTimersByTime(5000);
    expect(withHopes(chat(), id)?.muted).toBe(false);
  });
  it("keeps the last of several quick taps, even if an earlier one fails later", async () => {
    const [first, second] = [answer(), answer()];
    const one = atOnce(id, { pinned: true }, first.run);
    const two = atOnce(id, { pinned: false }, second.run);
    first.no(new Error("late"));
    await expect(one).rejects.toThrow();
    expect(withHopes(chat({ pinned: true }), id)?.pinned).toBe(false);
    second.ok();
    await two;
  });
  it("counts a message that arrives right after reading", async () => {
    await atOnce(id, { unread: 0 }, async () => undefined, 100);
    expect(withHopes(chat(), id)?.unread).toBe(0);
    expect(withHopes(chat({ unread: 1, ts: 200 }), id)?.unread).toBe(1);
  });
});
