import { EventStatus, MatrixEvent, type MatrixClient } from "matrix-js-sdk";
import { beforeEach, expect, it, vi } from "vitest";
import "@/matrix/sdkFixes";
import { createRecoveryKey } from "@/matrix/crypto";
import { pendingStorage, pushTag } from "@/matrix/session";
import { moveSavedGifs, savedGifs } from "@/matrix/stickers";
import { draftKeyOf, forgetDrafts, setDraft, useDrafts } from "@/settings";

beforeEach(() => localStorage.clear());

it("takes edits only from the author, and only encrypted ones for an encrypted message", () => {
  const event = (sender: string, encrypted: boolean) => new MatrixEvent({
    event_id: `$${Math.random()}`, sender, room_id: "!r", type: encrypted ? "m.room.encrypted" : "m.room.message",
    content: encrypted ? { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "x" } : { body: "* No", msgtype: "m.text", "m.new_content": { body: "No", msgtype: "m.text" } },
  });
  const edited = (ev: MatrixEvent, edit: MatrixEvent) => (ev.makeReplaced(edit), ev.replacingEvent() === edit);
  expect(edited(event("@a:hs", true), event("@a:hs", true))).toBe(true);
  expect(edited(event("@a:hs", true), event("@a:hs", false))).toBe(false);
  expect(edited(event("@a:hs", false), event("@a:hs", false))).toBe(true);
  expect(edited(event("@a:hs", false), event("@b:hs", false))).toBe(false);
  // Our own, before it's encrypted.
  const mine = event("@a:hs", false);
  mine.setStatus(EventStatus.SENDING);
  expect(edited(event("@a:hs", true), mine)).toBe(true);
});

it("doesn't replace a backup that this device can't open", async () => {
  const bootstrapSecretStorage = vi.fn();
  const crypto = { getSessionBackupPrivateKey: async () => null, bootstrapSecretStorage };
  const client = { getCrypto: () => crypto, http: { authedRequest: async () => ({ version: "1" }) } } as unknown as MatrixClient;
  await expect(createRecoveryKey(client)).rejects.toThrow("can't open your message backup");
  expect(bootstrapSecretStorage).not.toHaveBeenCalled();
});

it("keeps drafts and unsent messages of accounts apart", () => {
  setDraft(draftKeyOf("@a:hs", "!r"), "From A");
  setDraft(draftKeyOf("@b:hs", "!r", "$t"), "From B");
  expect(useDrafts.getState().drafts[draftKeyOf("@b:hs", "!r")]).toBeUndefined();
  forgetDrafts("@a:hs");
  expect(Object.values(useDrafts.getState().drafts)).toEqual(["From B"]);
  pendingStorage("@a:hs").setItem("mx_pending_events_!r", "[1]");
  expect(pendingStorage("@b:hs").getItem("mx_pending_events_!r")).toBeNull();
  expect(pendingStorage("@a:hs").getItem("mx_pending_events_!r")).toBe("[1]");
});

it("takes the keys of saved GIFs back from the server", async () => {
  let data = { gifs: [{ body: "a.gif", file: { url: "mxc://hs/a", key: { k: "secret" } } }, { body: "b.gif", url: "mxc://hs/b" }] as object[] };
  const client = {
    getSafeUserId: () => "@a:hs",
    getAccountData: () => ({ getContent: () => data }),
    setAccountData: async (_: string, d: typeof data) => void (data = d),
  } as unknown as MatrixClient;
  await moveSavedGifs(client);
  expect(JSON.stringify(data)).not.toContain("secret");
  expect(savedGifs(client).map((g) => g.body)).toEqual(["a.gif", "b.gif"]);
});

it("names an account in pushes with a word that says nothing about it", () => {
  localStorage.setItem("kite.accounts", JSON.stringify([{ userId: "@a:hs", deviceId: "D", baseUrl: "https://hs" }]));
  expect(pushTag("@a:hs")).toBe(pushTag("@a:hs"));
  expect(pushTag("@a:hs")).not.toContain("a:hs");
});
