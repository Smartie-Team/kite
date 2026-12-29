import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let rounds: typeof import("@/matrix/rounds");
let visible = true;
let heard: [string, EventListener][] = [];
const show = (now: boolean) => ((visible = now), document.dispatchEvent(new Event("visibilitychange")));
beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  localStorage.clear();
  visible = true;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => (visible ? "visible" : "hidden"));
  const listen = vi.spyOn(document, "addEventListener");
  rounds = await import("@/matrix/rounds");
  heard = listen.mock.calls.map(([type, f]) => [type, f as EventListener]);
});
// Otherwise the module of the last test goes on writing.
afterEach(() => (heard.forEach(([type, f]) => document.removeEventListener(type, f)), vi.useRealTimers(), vi.restoreAllMocks()));
const round = async () => {
  rounds.enter("asking");
  const at = Date.now();
  await vi.advanceTimersByTimeAsync(100);
  rounds.enter("working", at);
  await vi.advanceTimersByTimeAsync(100);
  rounds.enter("asking");
};

describe("being up to date", () => {
  it("needs an answer that's done, not only one that came", async () => {
    rounds.enter("asking");
    rounds.enter("working", Date.now());
    await vi.advanceTimersByTimeAsync(500);
    expect(rounds.caughtUp()).toBe(false);
    rounds.enter("asking");
    expect(rounds.caughtUp()).toBe(true);
  });
  it("starts anew each time Kite comes to the front", async () => {
    await round();
    expect(rounds.caughtUp()).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    show(false);
    await vi.advanceTimersByTimeAsync(5000);
    show(true);
    expect(rounds.caughtUp()).toBe(false);
    await round();
    expect(rounds.caughtUp()).toBe(true);
  });
  it("isn't shown by an answer to a question from before", async () => {
    rounds.enter("asking");
    const at = Date.now();
    await vi.advanceTimersByTimeAsync(5000);
    show(true);
    rounds.enter("working", at);
    rounds.enter("asking");
    expect(rounds.caughtUp()).toBe(false);
  });
  it("isn't reached by a request that failed", () => {
    rounds.enter("asking");
    rounds.enter("idle");
    rounds.enter("asking");
    expect(rounds.caughtUp()).toBe(false);
  });
});

describe("the log for reports", () => {
  it("puts quiet rounds in one line, and keeps what's out of the ordinary", async () => {
    for (let i = 0; i < 5; i++) await round();
    rounds.note("no answer", 15_000);
    const lines = rounds.roundLog().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("5 rounds");
    expect(lines[1]).toContain("no answer 15.0 s");
  });
  it("isn't written down again by a page that's closing after everything was deleted", () => {
    show(false);
    expect(localStorage.getItem("kite.rounds")).not.toBeNull();
    rounds.forgetRounds();
    show(true);
    show(false);
    expect(localStorage.getItem("kite.rounds")).toBeNull();
  });
});
