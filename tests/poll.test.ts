import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithLivePolls, haltPolls, revivePolls, whenInDoubt } from "@/matrix/poll";

const SYNC = "https://example.org/_matrix/client/v3/sync?since=s1&timeout=30000";
/** Answers from the list in turn. "dead" never answers. */
function server(...answers: ("dead" | string)[]) {
  const calls = vi.fn((_url: unknown, init?: RequestInit) => {
    const a = answers.shift()!;
    return new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      if (a !== "dead") resolve(new Response(a, { status: 200 }));
    });
  });
  vi.stubGlobal("fetch", calls);
  return calls;
}
afterEach(() => (vi.unstubAllGlobals(), vi.useRealTimers()));

describe("the long request for news", () => {
  it("is replaced when the app comes back", async () => {
    const calls = server("dead", "news");
    const answer = fetchWithLivePolls(SYNC, { signal: new AbortController().signal });
    await Promise.resolve();
    revivePolls();
    expect(await (await answer).text()).toBe("news");
    expect(calls).toHaveBeenCalledTimes(2);
  });
  it("is checked again and again when the answer is overdue, more patiently each time", async () => {
    vi.useFakeTimers();
    const doubt = vi.fn();
    whenInDoubt(doubt);
    const calls = server("dead", "dead", "dead", "news");
    const answer = fetchWithLivePolls(SYNC, { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(41_000);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(doubt).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1100);
    expect(calls).toHaveBeenCalledTimes(2);
    // A check must be answered at once, so it shows whether the server can be reached.
    expect(String(calls.mock.calls[1]![0])).toContain("since=s1&timeout=0");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(calls).toHaveBeenCalledTimes(3);
    expect(doubt).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(calls).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1100);
    expect(await (await answer).text()).toBe("news");
  });
  it("is asked again at once when another request gets through while a check hangs", async () => {
    vi.useFakeTimers();
    const calls = server("dead", "dead", "sent", "news");
    const answer = fetchWithLivePolls(SYNC, { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(43_000 + 6000);
    expect(calls).toHaveBeenCalledTimes(2);
    await fetchWithLivePolls("https://example.org/_matrix/client/v3/rooms/!a/receipt/m.read/$b");
    expect(await (await answer).text()).toBe("news");
  });
  it("ends when the SDK stops it", async () => {
    const calls = server("dead", "news");
    const stop = new AbortController();
    const answer = fetchWithLivePolls(SYNC, { signal: stop.signal });
    stop.abort();
    revivePolls();
    await expect(answer).rejects.toThrow("Aborted");
    expect(calls).toHaveBeenCalledTimes(1);
  });
  it("leaves other requests alone, also once polls have stopped for good", async () => {
    const calls = server("dead");
    void fetchWithLivePolls("https://example.org/_matrix/client/v3/rooms/!a/messages?timeout=1");
    revivePolls();
    expect(calls).toHaveBeenCalledTimes(1);
  });
  it("never asks again after it was stopped, as that would throw away the keys in the last answer", async () => {
    const calls = server("dead", "news");
    const done = vi.fn();
    void fetchWithLivePolls(SYNC, { signal: new AbortController().signal }).then(done, done);
    await Promise.resolve();
    haltPolls();
    void fetchWithLivePolls(SYNC).then(done, done);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
  });
});
