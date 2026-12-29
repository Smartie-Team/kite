import { beforeEach, expect, it, vi } from "vitest";

const start = async () => {
  vi.resetModules();
  const [drafts, sealed] = [await import("@/drafts"), await import("@/sealed")];
  await drafts.openDrafts();
  await sealed.sealedWritten();
  return { ...drafts, ...sealed };
};
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("kite.active", "@a:hs");
});

it("writes drafts and scheduled messages down so that nobody can read them, and reads them again", async () => {
  let k = await start();
  k.setDraft("@a:hs !r", "To the");
  k.setDraft("@a:hs !r", "To the mountains");
  k.rememberScheduled("@a:hs", "d1", { body: "Happy birthday" }, Date.now() + 1000);
  await k.sealedWritten();
  expect(localStorage.getItem("kite.drafts")).toBeTruthy();
  expect(JSON.stringify(localStorage)).not.toMatch(/mountains|birthday|!r/);
  k = await start();
  expect(k.useDrafts.getState().drafts).toEqual({ "@a:hs !r": "To the mountains" });
  expect(k.scheduledText("@a:hs", "d1")).toEqual({ body: "Happy birthday" });
  k.forgetDrafts("@a:hs");
  await k.sealedWritten();
  k = await start();
  expect(k.useDrafts.getState().drafts).toEqual({});
  expect(k.scheduledText("@a:hs", "d1")).toBeUndefined();
});

it("takes over what an older version kept in plain words", async () => {
  localStorage.setItem("kite.drafts", JSON.stringify({ state: { drafts: { "@a:hs !r": "Old words" } }, version: 1 }));
  localStorage.setItem("kite.scheduled", JSON.stringify({ d1: { body: "Later words" } }));
  const k = await start();
  expect(k.useDrafts.getState().drafts).toEqual({ "@a:hs !r": "Old words" });
  expect(k.scheduledText("@a:hs", "d1")).toEqual({ body: "Later words" });
  expect(JSON.stringify(localStorage)).not.toMatch(/words/);
});

it("starts empty when the key is gone", async () => {
  let k = await start();
  k.setDraft("@a:hs !r", "Hi");
  await k.sealedWritten();
  await k.forgetSealKey();
  k = await start();
  expect(k.useDrafts.getState().drafts).toEqual({});
});
