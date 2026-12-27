import { EventEmitter } from "node:events";
import { SyncState, type MatrixClient } from "matrix-js-sdk";
import { describe, expect, it, vi } from "vitest";
import { isNews, nextTime, readNews, syncDrafts } from "@/matrix/draftSync";
import { draftKeyOf, setDraft } from "@/settings";

describe("drafts on all devices", () => {
  it("takes only what a Kite could have sent", () => {
    expect(readNews({ room_id: "!a:b", text: "Hi", at: 5, more: 1 })).toEqual({ room_id: "!a:b", text: "Hi", at: 5 });
    expect(readNews({ room_id: "!a:b", thread_id: "$t", text: "", at: 5 })).toEqual({ room_id: "!a:b", thread_id: "$t", text: "", at: 5 });
    for (const bad of [{}, { room_id: "a", text: "", at: 1 }, { room_id: "!a", text: 1, at: 1 }, { room_id: "!a", text: "", at: "1" }, { room_id: "!a", text: "", at: NaN }, { room_id: "!a", thread_id: 1, text: "", at: 1 }, { room_id: "!a", text: "x".repeat(20_000), at: 1 }])
      expect(readNews(bad)).toBeNull();
  });
  it("lets the later change win, but not over what is being written here", () => {
    expect(isNews(undefined, 1)).toBe(true);
    expect(isNews({ at: 5 }, 5)).toBe(false);
    expect(isNews({ at: 5 }, 6)).toBe(true);
    expect(isNews({ at: 5, waiting: true }, 6)).toBe(false);
  });
  it("comes after what it changes, whatever the clocks say", () => {
    expect(nextTime(undefined, 100)).toBe(100);
    expect(nextTime({ at: 500 }, 100)).toBe(501);
  });
  it("takes a draft back that was sent as a message while it was on its way to the others", async () => {
    vi.useFakeTimers();
    const told: string[] = [];
    let arrive = () => undefined as void;
    const client = Object.assign(new EventEmitter(), {
      clientRunning: true,
      getSafeUserId: () => "@me:hs",
      getDeviceId: () => "PHONE",
      getSyncState: () => SyncState.Syncing,
      getSyncStateData: () => null,
      getCrypto: () => ({ getUserDeviceInfo: async () => new Map([["@me:hs", new Map([["PHONE", {}], ["MAC", {}]])]]), getDeviceVerificationStatus: async () => ({ isVerified: () => true }) }),
      encryptAndSendToDevice: (_type: string, _to: object, news: { text: string }) => (told.push(news.text), new Promise<void>((r) => (arrive = r))),
    });
    const stop = syncDrafts(client as unknown as MatrixClient);
    const key = draftKeyOf("@me:hs", "!a:b");
    setDraft(key, "See you at");
    await vi.advanceTimersByTimeAsync(4100);
    expect(told).toEqual(["See you at"]);
    setDraft(key, "");
    arrive();
    await vi.advanceTimersByTimeAsync(4100);
    expect(told).toEqual(["See you at", ""]);
    stop();
    vi.useRealTimers();
  });
});
