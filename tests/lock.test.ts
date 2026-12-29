import { beforeEach, expect, it, vi } from "vitest";

const kept = vi.hoisted(() => new Map<string, string>());
/** The clock nobody can set. */
const time = vi.hoisted(() => ({ ms: 0 }));
vi.mock("@/platform", async (real) => ({
  ...(await real<object>()),
  clock: async () => time.ms,
  secureStore: { get: async (k: string) => kept.get(k) ?? null, set: async (k: string, v: string) => void kept.set(k, v), remove: async (k: string) => void kept.delete(k), removeAll: async () => undefined },
}));
const start = async () => {
  vi.resetModules(); // Like a new page: only what was written down is still there.
  const lock = await import("@/lock");
  await lock.loadCodes();
  return lock;
};
const A = "@a:hs", B = "@b:hs", C = "@c:hs";
const signedIn = (...ids: string[]) => localStorage.setItem("kite.accounts", JSON.stringify(ids.map((userId) => ({ userId, deviceId: "D", baseUrl: "https://hs" }))));
beforeEach(() => {
  vi.useRealTimers();
  time.ms = 1_000_000;
  kept.clear();
  localStorage.clear();
  sessionStorage.clear();
  signedIn(A, B, C);
  localStorage.setItem("kite.active", A);
});

it("knows each passcode by what it's for, and keeps none of them in the open", async () => {
  let lock = await start();
  await lock.setCode({ for: "main" }, "111111", "six");
  await lock.setCode({ for: "own", userId: B }, "222222");
  await lock.setCode({ for: "wipe" }, "333333");
  await lock.setCode({ for: "only", userId: C }, "444444");
  lock = await start();
  expect(lock.useLocked.getState().locked).toBe(true);
  expect(await lock.ask("111111")).toEqual({ is: "main" });
  expect(await lock.ask("222222")).toEqual({ is: "own", userId: B });
  expect(await lock.ask("333333")).toEqual({ is: "wipe" });
  const only = await lock.ask("444444");
  expect(only).toMatchObject({ is: "only", userId: C });
  expect(await lock.ask("555555")).toEqual({ is: "wrong" });
  expect(JSON.stringify(localStorage)).not.toMatch(/salt|wipe|[0-9a-f]{64}/);

  // Then it's the only passcode, and nothing tells that there were others.
  await lock.setAlone((only as { codes: import("@/lock").Codes }).codes);
  expect(await lock.ask("444444")).toEqual({ is: "main" });
  for (const gone of ["111111", "222222", "333333"]) expect(await lock.ask(gone)).toEqual({ is: "wrong" });
}, 20_000);

it("takes no passcode twice, and drops the others when the kind changes", async () => {
  const lock = await start();
  await lock.setCode({ for: "main" }, "111111", "six");
  await lock.setCode({ for: "wipe" }, "333333");
  expect(await lock.isTaken({ for: "own", userId: B }, "333333", "six")).toBe(true);
  expect(await lock.isTaken({ for: "main" }, "333333", "six")).toBe(true);
  expect(await lock.isTaken({ for: "main" }, "111111", "six")).toBe(false); // Its own.
  await lock.setCode({ for: "main" }, "121212", "six");
  expect(await lock.ask("333333")).toEqual({ is: "wipe" });
  await lock.setCode({ for: "main" }, "4444", "four");
  expect(lock.useCodes.getState().codes?.wipe).toBeUndefined();
  expect(await lock.ask("4444")).toEqual({ is: "main" });
}, 20_000);

const tries = () => (JSON.parse(kept.get("kite.tries") ?? "null") as { n: number } | null)?.n ?? 0;
it("counts wrong passcodes on after a restart, also when Kite was closed before it answered", async () => {
  let lock = await start();
  await lock.setCode({ for: "main" }, "111111", "six");
  for (let i = 0; i < 3; i++) await lock.ask("000000");
  lock = await start();
  void lock.ask("000000"); // Nobody waits for the answer.
  await vi.waitFor(() => expect(tries()).toBe(4));
  lock = await start();
  await lock.ask("000000");
  lock = await start();
  expect(tries()).toBe(5);
  expect(lock.useTries.getState().until).toBeGreaterThan(Date.now() + 20_000);
  expect(await lock.ask("111111")).toEqual({ is: "wrong" }); // Too early.
  expect(tries()).toBe(5);
  time.ms += 31_000;
  expect(await lock.ask("111111")).toEqual({ is: "main" });
  expect(kept.has("kite.tries")).toBe(false);
  expect([4, 5, 6, 20].map(lock.waitMs)).toEqual([0, 30_000, 60_000, 3_600_000]);
}, 20_000);

it("gives a machine no way around the wait", async () => {
  let lock = await start();
  await lock.setCode({ for: "main" }, "111111", "six");
  await lock.setCode({ for: "own", userId: B }, "222222");
  // All at once.
  await Promise.all(["000001", "000002", "000003"].map((c) => lock.ask(c)));
  expect(tries()).toBe(3);
  // With a passcode it knows in between.
  expect(await lock.ask("222222")).toEqual({ is: "own", userId: B });
  await lock.ask("000004");
  expect(await lock.ask("222222")).toEqual({ is: "own", userId: B });
  await lock.ask("000005");
  expect(await lock.ask("222222")).toEqual({ is: "wrong" });
  expect(tries()).toBe(5);
  // Setting the date forward.
  vi.setSystemTime(Date.now() + 86_400_000);
  lock = await start();
  expect(await lock.ask("111111")).toEqual({ is: "wrong" });
  vi.useRealTimers();
  // Starting the device again: its clock begins at nothing, and so does the wait.
  time.ms = 5000;
  lock = await start();
  time.ms += 29_000;
  expect(await lock.ask("111111")).toEqual({ is: "wrong" });
  time.ms += 2000;
  expect(await lock.ask("111111")).toEqual({ is: "main" });
}, 20_000);

it("forgives mistakes after a day", async () => {
  const lock = await start();
  await lock.setCode({ for: "main" }, "111111", "six");
  for (let i = 0; i < 4; i++) await lock.ask("000000");
  time.ms += 86_400_001;
  await lock.ask("000000");
  expect(tries()).toBe(1);
}, 20_000);

it("goes on with a passcode from an older version, and learns what it looks like", async () => {
  let lock = await start();
  const hash = await lock.hashPasscode("2468", "salt");
  localStorage.setItem("kite.lock", JSON.stringify({ state: { hash, salt: "salt", biometrics: true, autoLockMinutes: 60 }, version: 0 }));
  lock = await start();
  expect(lock.useLocked.getState().locked).toBe(true);
  expect(lock.useLock.getState()).toMatchObject({ on: true, kind: "old", biometrics: true, autoLockMinutes: 60 });
  expect(localStorage.getItem("kite.lock")).not.toContain(hash);
  expect(await lock.ask("2468")).toEqual({ is: "main" });
  expect(lock.useLock.getState().kind).toBe("four");
});

it("opens the account a passcode or Face ID is for", async () => {
  const lock = await start();
  await lock.setCode({ for: "main" }, "111111", "six");
  expect(lock.faceAccount()).toBe(A);
  await lock.setCode({ for: "own", userId: B }, "222222");
  localStorage.setItem("kite.active", C);
  lock.noteLast();
  localStorage.setItem("kite.active", B);
  // In B: the main passcode goes back to C, and so does Face ID, as nobody said that it may open B.
  expect(lock.mainAccount()).toBe(C);
  expect(lock.faceAccount()).toBe(C);
  lock.useLock.setState({ opens: A });
  expect(lock.faceAccount()).toBe(A);
  // A tapped notification wins, but only where the same passcode would do.
  lock.want(C);
  expect(lock.faceAccount()).toBe(C);
  lock.want(B);
  expect(lock.faceAccount()).toBe(A);
});

it("stays open over a restart of its own, but not into an account with another passcode", async () => {
  let lock = await start();
  await lock.setCode({ for: "main" }, "111111", "six");
  await lock.setCode({ for: "own", userId: B }, "222222");
  lock.stayOpenFor(C);
  lock = await start();
  expect(lock.useLocked.getState().locked).toBe(false);
  lock.stayOpenFor(B);
  lock = await start();
  expect(lock.useLocked.getState().locked).toBe(true);
  lock.stayOpenFor(A); // Locked, so there's nothing to keep open.
  lock = await start();
  expect(lock.useLocked.getState().locked).toBe(true);
});

it("forgets an account's passcode with the account, but not the one that deletes the others, and the lock with the last one", async () => {
  let lock = await start();
  await lock.setCode({ for: "main" }, "111111", "six");
  await lock.setCode({ for: "own", userId: B }, "222222");
  await lock.setCode({ for: "only", userId: B }, "444444");
  signedIn(A);
  await lock.forgetLock(B, 1);
  expect(lock.useCodes.getState().codes).toMatchObject({ own: {}, only: { userId: B } });
  lock = await start();
  expect(await lock.ask("444444")).toMatchObject({ is: "only", userId: B });
  signedIn();
  await lock.forgetLock(A, 0);
  expect(lock.useLock.getState().on).toBe(false);
  expect(kept.size).toBe(0);
});

it("doesn't ask a new app for a passcode the Keychain still has from a deleted one", async () => {
  kept.set("kite.codes", JSON.stringify({ salt: "s", main: "x", own: {} }));
  const lock = await start();
  expect(lock.useLocked.getState().locked).toBe(false);
  expect(kept.size).toBe(0);
});
