import { expect, type Page } from "@playwright/test";
import { message, PASSWORD, uniqueName } from "./helpers";

/**
 * Some apps and bots answer a message in a thread without saying that the answer belongs to the thread.
 * The server then counts it in the chat, while it shows in the thread.
 */
export async function strayAnswers(a: Page, user: string, server: string): Promise<void> {
  const call = async (method: string, path: string, token: string | null, body?: unknown) =>
    (await fetch(`http://${server}/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json() as Promise<Record<string, string>>;
  const { access_token: bot } = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { room_id } = await call("POST", "/createRoom", bot!, { name: "Workshop", preset: "private_chat", invite: [user] });
  let n = 0;
  const say = async (body: string, relates?: object) => (await call("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/m.room.message/${Date.now()}${n++}`, bot, { msgtype: "m.text", body, ...(relates ? { "m.relates_to": relates } : {}) })).event_id!;
  const root = await say("Which glue?");
  const row = a.locator(".chat-row", { hasText: "Workshop" });
  await row.click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(message(a, "Which glue")).toBeVisible({ timeout: 15_000 });
  const first = await say("The white one", { rel_type: "m.thread", event_id: root });
  await a.locator(".comments").click({ timeout: 15_000 });
  await expect(a.locator(".info-pane .message", { hasText: "The white one" })).toBeVisible();
  await a.waitForTimeout(1000);
  await a.keyboard.press("Escape");
  await a.keyboard.press("Escape");
  await expect(a.locator(".composer")).toHaveCount(0);

  const away = async () => {
    await a.keyboard.press("Escape");
    await a.keyboard.press("Escape");
    await expect(a.locator(".composer")).toHaveCount(0);
  };
  const badges = row.locator(".badge");
  const inThread = (text: string) => a.locator(".info-pane .message", { hasText: text });

  // Counted once, in the thread, and gone once the thread was read.
  await say("Or the yellow one", { "m.in_reply_to": { event_id: first } });
  await say("Yellow it is", { rel_type: "m.thread", event_id: root });
  await expect(row).toContainText("Yellow it is", { timeout: 15_000 });
  await expect(badges).toHaveText(["2"]);
  await row.click();
  await a.waitForTimeout(1000);
  await expect(badges).toHaveText(["2"]);
  await a.locator(".comments").click();
  await expect(inThread("Yellow it is")).toBeVisible();
  await expect(inThread("Or the yellow one")).toBeVisible();
  await expect(badges).toHaveCount(0, { timeout: 10_000 });

  // The same as the last word, with something unread in the chat as well. Reading the thread doesn't cover that.
  await away();
  await say("Lunch at noon");
  await say("Or none at all", { "m.in_reply_to": { event_id: first } });
  await expect(row).toContainText("Or none at all", { timeout: 15_000 });
  await expect(badges).toHaveText(["1", "1"]);
  await row.click();
  await expect(message(a, "Lunch at noon")).toBeVisible();
  await expect(badges).toHaveText(["1"], { timeout: 10_000 });
  await a.locator(".comments").click();
  await expect(inThread("Or none at all")).toBeVisible();
  await expect(badges).toHaveCount(0, { timeout: 10_000 });

  // The server agrees, so it stays that way, and new messages count from one again.
  await away();
  await a.reload();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await a.waitForTimeout(1500);
  await expect(badges).toHaveCount(0);
  await say("Back to work");
  await expect(badges).toHaveText(["1"], { timeout: 15_000 });
  await say("After a nap", { "m.in_reply_to": { event_id: first } });
  await expect(row).toContainText("After a nap", { timeout: 15_000 });
  await row.click({ button: "right" });
  await a.getByRole("menuitem", { name: "Mark as read" }).click();
  await expect(badges).toHaveCount(0, { timeout: 10_000 });
}
