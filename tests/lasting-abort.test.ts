import { afterEach, expect, it, vi } from "vitest";
import { abortsAreErrors } from "@/lastingDb";

afterEach(() => vi.unstubAllGlobals());

it("a save that the device ends after its last write counts as failed, instead of never ending", async () => {
  const txn = Object.assign(new EventTarget(), { onerror: null as ((e: Event) => void) | null });
  vi.stubGlobal("IDBDatabase", class { transaction() { return txn; } });
  abortsAreErrors();
  const db = new (IDBDatabase as unknown as new () => IDBDatabase)();
  // What the SDK does: it doesn't listen for "abort".
  const saved = new Promise((_, reject) => (db.transaction("sync").onerror = () => reject(new Error("not saved"))));
  txn.dispatchEvent(new Event("abort"));
  await expect(saved).rejects.toThrow("not saved");
});
