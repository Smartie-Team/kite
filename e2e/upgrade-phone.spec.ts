import { expect, test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";

test("a chat that moved to a new room can be followed there, also when the server is slow to show it", async ({ browser }) => {
  const a = await newPage(browser, { serviceWorkers: "block" });
  await signUp(a, uniqueName("uma"));
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: "Skip" }).click();
  await a.getByLabel("Group name").fill("Old house");
  const [made] = await Promise.all([a.waitForResponse((r) => r.url().includes("/createRoom") && r.request().method() === "POST"), a.getByRole("button", { name: "Create", exact: true }).click()]);
  const { room_id: roomId } = await made.json() as { room_id: string };
  await expect(a.locator(".chat-header", { hasText: "Old house" })).toBeVisible({ timeout: 15_000 });

  const auth = (await made.request().allHeaders()).authorization!;
  const host = new URL(made.url()).origin;
  const api = (path: string, method: string, data: object) => a.request.fetch(`${host}/_matrix/client/v3/${path}`, { method, data, headers: { authorization: auth } });
  // Another person moved the chat: here the new room is one this account has left, so it has to join.
  const next = (await (await api("createRoom", "POST", { name: "New house", preset: "public_chat" })).json()) as { room_id: string };
  await expect(a.locator(".chat-header", { hasText: "Old house" })).toBeVisible();
  const helper = await newPage(browser, { serviceWorkers: "block" });
  const [reg] = await Promise.all([helper.waitForResponse((r) => r.url().includes("/keys/upload")), signUp(helper, uniqueName("vic"))]);
  const theirs = (await reg.request().allHeaders()).authorization!;
  await a.request.post(`${host}/_matrix/client/v3/join/${encodeURIComponent(next.room_id)}`, { headers: { authorization: theirs }, data: {} });
  await api(`rooms/${encodeURIComponent(next.room_id)}/leave`, "POST", {});
  await api(`rooms/${encodeURIComponent(roomId)}/state/m.room.tombstone`, "PUT", { body: "Moved", replacement_room: next.room_id });

  await a.route(/\/sync\?/, async (route) => (await new Promise((r) => setTimeout(r, 1200)), route.continue().catch(() => undefined)));
  await a.getByRole("button", { name: "Continue there" }).click({ timeout: 20_000 });
  await expect(a.locator(".chat-header", { hasText: "New house" })).toBeVisible({ timeout: 20_000 });
  await expect(a.locator(".composer textarea")).toBeVisible();
});
