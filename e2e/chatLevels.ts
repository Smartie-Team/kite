import { expect, type Page } from "@playwright/test";
import { message, PASSWORD, uniqueName } from "./helpers";

/** Sets what a group notifies about, and asks the server itself what it counts. That decides about pushes as well. */
export async function chatLevels(a: Page, me: string, server: string): Promise<void> {
  const call = async <T = Record<string, string>>(method: string, path: string, token: string | null, body?: unknown) =>
    (await fetch(`http://${server}/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json() as Promise<T>;
  const { access_token: bot } = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { access_token: other } = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { access_token: mine } = await call("POST", "/login", null, { type: "m.login.password", identifier: { type: "m.id.user", user: me }, password: PASSWORD });
  const { room_id } = await call("POST", "/createRoom", bot!, { name: "Bakery", preset: "public_chat", invite: [me] });
  // Servers have other rules for two people.
  await call("POST", `/join/${encodeURIComponent(room_id!)}`, other!, {});
  let n = 0;
  const say = async (body: string, at = false) =>
    (await call("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/m.room.message/${Date.now()}${n++}`, bot!, { msgtype: "m.text", body, "m.mentions": at ? { user_ids: [me] } : {} })).event_id!;
  let asked = 0;
  const counted = async () => {
    // Synapse gives the same answer for two minutes to the same question.
    const filter = encodeURIComponent(JSON.stringify({ room: { timeline: { limit: ++asked } } }));
    type Sync = { rooms?: { join?: Record<string, { unread_notifications?: { notification_count?: number; highlight_count?: number } }> } };
    const c = (await call<Sync>("GET", `/sync?filter=${filter}`, mine!)).rooms?.join?.[room_id!]?.unread_notifications;
    return [c?.notification_count ?? 0, c?.highlight_count ?? 0];
  };
  await say("Bread or rolls?");
  const row = a.locator(".chat-row", { hasText: "Bakery" });
  const badge = row.locator(".badge:not(.thread-badge)");
  const at = row.getByRole("img", { name: "You were mentioned" });
  await row.click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(message(a, "Bread or rolls")).toBeVisible({ timeout: 15_000 });
  const level = async (label: string) => {
    if (!(await a.locator(".chat-header").isVisible())) await row.click();
    await a.locator(".chat-header").getByRole("button", { name: "More" }).click();
    await a.getByRole("menuitem", { name: "Notifications" }).click();
    if (process.env.SHOTS && label === "Nothing") await a.waitForTimeout(300), await a.screenshot({ path: `${process.env.SHOTS}/chat-level.png` });
    await a.getByRole("menuitem", { name: label }).click();
    await expect(a.locator(".toast").last()).toBeVisible();
    await expect.poll(counted, { timeout: 10_000 }).toEqual([0, 0]);
    await a.waitForTimeout(800);
    // Closed, so that what comes next is unread.
    await a.keyboard.press("Escape");
    await expect(a.locator(".chat-header")).toHaveCount(0);
  };

  await level("Nothing");
  await expect(row.locator(".muted-icon")).toBeVisible();
  await say("Not a sound");
  await say("Not even for you", true);
  await expect(badge).toHaveText("2", { timeout: 15_000 });
  await expect(badge).toHaveAttribute("data-muted", "true");
  expect(await counted()).toEqual([0, 0]);

  await level("Only mentions");
  await say("Not for you");
  await expect(badge).toHaveText("1", { timeout: 15_000 });
  expect(await counted()).toEqual([0, 0]);
  await say("For you", true);
  await expect.poll(async () => (await counted())[1], { timeout: 10_000 }).toBe(1);
  await expect(at).toBeVisible({ timeout: 10_000 });

  await level("All messages");
  await expect(row.locator(".muted-icon")).toHaveCount(0);
  await say("For everyone");
  await expect.poll(counted, { timeout: 10_000 }).toEqual([1, 0]);
  await expect(badge).not.toHaveAttribute("data-muted", "true");

  // The page about the group says the same, and changes it as well.
  await row.click();
  await a.locator(".chat-peer").click();
  const line = a.locator(".info-pane .row", { hasText: "Notifications" });
  await expect(line).toContainText("All messages");
  await line.click();
  await a.getByRole("menuitem", { name: "Nothing" }).click();
  await expect(line).toContainText("Nothing");
  if (process.env.SHOTS) await a.waitForTimeout(500), await a.screenshot({ path: `${process.env.SHOTS}/chat-level-info.png` });
  await a.waitForTimeout(1000);
  await a.reload();
  await expect(row.locator(".muted-icon")).toBeVisible({ timeout: 20_000 });
}
