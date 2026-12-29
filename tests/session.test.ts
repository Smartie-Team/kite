import { beforeEach, expect, it, vi } from "vitest";

let databases: string[] = [];
vi.stubGlobal("indexedDB", {
  databases: async () => databases.map((name) => ({ name })),
  deleteDatabase: (name: string) => {
    const req = {} as { onsuccess?: () => void };
    databases = databases.filter((d) => d !== name);
    queueMicrotask(() => req.onsuccess?.());
    return req;
  },
});
const { forgetAccount, keptDevice, listAccounts, loadLeft, loadSecrets, moveLeft, orphans, saveSession, updateAccount, updateTokens } = await import("@/matrix/session");
const { isFull } = await import("@/matrix/recover");

const HS = { domain: "hs", baseUrl: "https://hs" };
const A = { userId: "@a:hs", deviceId: "ONE", baseUrl: HS.baseUrl };
const keysOf = (user: string, device: string) => `kite-crypto-${user}-${device}::matrix-sdk-crypto`;
beforeEach(() => {
  localStorage.clear();
  databases = [];
});

it("keeps the message keys of the last device until a new one has taken them over", async () => {
  await saveSession(A, { accessToken: "t1" });
  const first = (await loadSecrets("@a:hs"))!.storageKey;
  databases = [keysOf("@a:hs", "ONE"), "matrix-js-sdk:kite-@a:hs"];
  await saveSession({ ...A, deviceId: "TWO" }, { accessToken: "t2" });
  expect(databases).toEqual([keysOf("@a:hs", "ONE")]);
  expect(await loadSecrets("@a:hs")).toMatchObject({ of: { deviceId: "TWO" } });
  expect((await loadSecrets("@a:hs"))!.storageKey).not.toBe(first);

  // Without room, or closed halfway: the next start tries again.
  await expect(moveLeft("@a:hs", () => Promise.reject(new Error("no")))).rejects.toThrow("no");
  expect(await loadLeft("@a:hs")).toEqual([{ deviceId: "ONE", storageKey: first }]);
  const move = vi.fn(async () => undefined);
  await moveLeft("@a:hs", move);
  expect(move).toHaveBeenCalledExactlyOnceWith({ deviceId: "ONE", storageKey: first }, "kite-crypto-@a:hs-ONE");
  expect([databases, await loadLeft("@a:hs")]).toEqual([[], []]);
});

it("goes on with the same keys when the same device comes back", async () => {
  await saveSession(A, { accessToken: "t1" });
  const { storageKey } = (await loadSecrets("@a:hs"))!;
  databases = [keysOf("@a:hs", "ONE")];
  await saveSession(A, { accessToken: "t2" });
  expect([(await loadSecrets("@a:hs"))!.storageKey, databases, await loadLeft("@a:hs")]).toEqual([storageKey, [keysOf("@a:hs", "ONE")], []]);
});

it("offers the device of the account that signs in, not of another one on that server", async () => {
  await saveSession(A, { accessToken: "a" });
  await saveSession({ ...A, userId: "@b:hs", deviceId: "B" }, { accessToken: "b" });
  expect(keptDevice(HS)).toBeUndefined();
  updateAccount("@a:hs", { ended: true });
  expect(keptDevice(HS)).toBe("ONE");
  updateAccount("@b:hs", { ended: true });
  expect(["b", "@b:hs", " @B ", "c", "b@mail.org", undefined].map((n) => keptDevice(HS, n))).toEqual(["B", "B", "B", undefined, undefined, undefined]);
});

it("doesn't lose the refresh token when the server doesn't send a new one", async () => {
  await saveSession(A, { accessToken: "t1", refreshToken: "r1" });
  expect(await updateTokens("@a:hs", { accessToken: "t2" })).toBe("r1");
  expect(await loadSecrets("@a:hs")).toMatchObject({ accessToken: "t2", refreshToken: "r1" });
  expect(await updateTokens("@a:hs", { accessToken: "t3", refreshToken: "r2" })).toBe("r2");
});

it("removes one account and nothing of another with a similar name", async () => {
  await saveSession(A, { accessToken: "a" });
  await saveSession({ ...A, userId: "@a:hs.org" }, { accessToken: "b" });
  localStorage.setItem("kite.pending.@a:hs.mx_pending_events_!r", "1");
  localStorage.setItem("kite.pending.@a:hs.org.mx_pending_events_!r", "2");
  localStorage.setItem("kite.newKey.@a:hs", "a new recovery key");
  await forgetAccount("@a:hs", true);
  expect(listAccounts().map((a) => a.userId)).toEqual(["@a:hs.org"]);
  expect(Object.keys(localStorage).filter((k) => k.startsWith("kite.pending"))).toEqual(["kite.pending.@a:hs.org.mx_pending_events_!r"]);
  // Nobody has saved it, and it still opens the backup.
  expect([localStorage.getItem("kite.newKey.@a:hs"), orphans()]).toEqual(["a new recovery key", ["@a:hs"]]);
});

it("knows a full device from other errors", () => {
  expect([new DOMException("x", "QuotaExceededError"), new Error("DomException AbortError (20): the transaction was aborted"), new Error("Quota exceeded")].map(isFull)).toEqual([true, true, true]);
  expect([new Error("Unknown event"), undefined, new TypeError("offline")].map(isFull)).toEqual([false, false, false]);
});
