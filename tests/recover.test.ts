import { EventEmitter } from "node:events";
import { ClientEvent, SyncState, type IndexedDBStore, type MatrixClient } from "matrix-js-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const p = vi.hoisted(() => ({ reload: vi.fn(async () => undefined) }));
vi.mock("@/platform", async (real) => ({ ...(await real<object>()), beforeRestart: p.reload, onReturn: () => () => undefined }));

const SYNC = "https://example.org/_matrix/client/v3/sync?since=s1&timeout=30000";
const TEN_MINUTES = 10 * 60_000;
let answers: (string | "dead" | "offline")[];
let stop: () => void;
let client: EventEmitter;
let store: EventEmitter;
let poll: typeof import("@/matrix/poll");

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  p.reload.mockClear();
  sessionStorage.clear();
  localStorage.clear();
  answers = [];
  vi.stubGlobal("fetch", vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const a = answers.shift() ?? "dead";
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    if (a === "offline") reject(new TypeError("Load failed"));
    else if (a !== "dead") resolve(new Response(a));
  })));
  poll = await import("@/matrix/poll");
  const { watchHealth } = await import("@/matrix/recover");
  const crypto = { processSyncChanges: async () => undefined, getSessionBackupPrivateKey: async () => null };
  client = Object.assign(new EventEmitter(), { getCrypto: () => crypto, getSafeUserId: () => "@me:hs", getRooms: () => [] });
  store = Object.assign(new EventEmitter(), { backend: { getClientOptions: async () => ({}) } });
  stop = watchHealth(client as unknown as MatrixClient, store as unknown as IndexedDBStore);
});
afterEach(() => (stop(), vi.unstubAllGlobals(), vi.useRealTimers()));

describe("Kite starts again", () => {
  it("never because of the network: a new page wouldn't reach the server either", async () => {
    void poll.fetchWithLivePolls(SYNC, { signal: new AbortController().signal }).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    expect(p.reload).not.toHaveBeenCalled();
  });
  it("never while the SDK waits for the network to come back", async () => {
    answers = ["offline"];
    await poll.fetchWithLivePolls(SYNC).catch(() => undefined);
    client.emit(ClientEvent.Sync, SyncState.Reconnecting);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    expect(p.reload).not.toHaveBeenCalled();
  });
  it("when it got an answer and never gets done with it", async () => {
    answers = ["{}"];
    await poll.fetchWithLivePolls(SYNC);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(p.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(p.reload).toHaveBeenCalled();
  });
  it("never because of an answer the last account didn't get done with", async () => {
    answers = ["{}", "dead"];
    await poll.fetchWithLivePolls(SYNC);
    // Signing in: the first answer takes its time, and has no "since".
    void poll.fetchWithLivePolls(SYNC.replace("since=s1&", "")).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    expect(p.reload).not.toHaveBeenCalled();
  });
  it("only once a recording that couldn't be sent has been sent or thrown away", async () => {
    const { useUploads } = await import("@/matrix/messages");
    const upload = (as: string, error: string | null) => useUploads.setState({ uploads: [{ id: "u", error, attachment: { as } }] as never });
    upload("voice", "Load failed");
    answers = ["{}"];
    await poll.fetchWithLivePolls(SYNC);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES);
    expect(p.reload).not.toHaveBeenCalled();
    // A photo can be picked again, and must not keep Kite from working.
    upload("photo", "Load failed");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(p.reload).toHaveBeenCalled();
  });
  /** The page doesn't run for a while: the clock goes on, the timers don't. */
  const freeze = (ms: number) => vi.setSystemTime(Date.now() + ms);
  it("also when someone only ever looks for a moment, and the device sleeps in between", async () => {
    answers = ["{}"];
    await poll.fetchWithLivePolls(SYNC);
    for (let i = 0; i < 4 && !p.reload.mock.calls.length; i++) {
      await vi.advanceTimersByTimeAsync(30_000);
      freeze(TEN_MINUTES);
    }
    expect(p.reload).toHaveBeenCalled();
  });
  it("soon, when the device went to sleep in the middle of an answer", async () => {
    answers = ["{}"];
    await poll.fetchWithLivePolls(SYNC);
    await vi.advanceTimersByTimeAsync(3000);
    freeze(TEN_MINUTES);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(p.reload).toHaveBeenCalled();
  });
  it("not because the device slept while Kite was up to date", async () => {
    answers = ["{}", "dead", "{}", "{}", "dead", "{}"];
    for (let i = 0; i < 2; i++) {
      await poll.fetchWithLivePolls(SYNC);
      void poll.fetchWithLivePolls(SYNC).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(5000);
      freeze(TEN_MINUTES);
      await vi.advanceTimersByTimeAsync(3000);
    }
    expect(p.reload).not.toHaveBeenCalled();
  });
  it("even if the iPhone app or the drafts never say that they're ready", async () => {
    p.reload.mockImplementation(() => new Promise(() => undefined));
    const { restart, lastRestart } = await import("@/matrix/recover");
    const left = vi.fn();
    void restart(client as unknown as MatrixClient, "a test").then(left, left);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(lastRestart()?.why).toBe("a test");
    expect(left).toHaveBeenCalled();
    p.reload.mockImplementation(async () => undefined);
  });
});

describe("saving", () => {
  it("doesn't hold up the news, even if it never ends", async () => {
    const { saveAside } = await import("@/matrix/recover");
    const it = { save: vi.fn(() => new Promise<void>(() => undefined)) };
    saveAside(it as unknown as IndexedDBStore);
    const done = vi.fn();
    void it.save().then(done);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalled();
  });
  it("may fail without the SDK deleting what was saved before", async () => {
    const { secondTry } = await import("@/matrix/recover");
    const it = { _backend: { syncToDatabase: async () => { throw new Error("aborted"); }, getSavedSync: async () => { throw new Error("broken"); } } };
    secondTry(it as unknown as IndexedDBStore);
    await expect(it._backend.syncToDatabase()).resolves.toBeUndefined();
    await expect(it._backend.getSavedSync()).rejects.toThrow("broken");
  });
});
