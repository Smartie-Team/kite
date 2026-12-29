import { expect, type Page } from "@playwright/test";
import { message, PASSWORD, uniqueName } from "./helpers";

/** Someone is mentioned twice in a long thread. The thread leads to both, as Telegram does in its topics. */
export async function threadMentions(a: Page, me: string, server: string, phone = false): Promise<void> {
  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const headers = { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const res = await fetch(`http://${server}/_matrix/client/v3${path}`, { method, headers, body: JSON.stringify(body) });
    expect(res.ok, `${method} ${path}`).toBe(true);
    return (await res.json()) as Record<string, string>;
  };
  const bot = (await call("POST", "/register", "", { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } })).access_token!;
  const room = encodeURIComponent((await call("POST", "/createRoom", bot, { name: "Greenhouse", preset: "public_chat", invite: [me] })).room_id!);
  let n = 0;
  const say = async (body: string, root?: string, at?: boolean) =>
    (await call("PUT", `/rooms/${room}/send/m.room.message/${Date.now()}${n++}`, bot, { msgtype: "m.text", body, "m.mentions": at ? { user_ids: [me] } : {}, ...(root ? { "m.relates_to": { rel_type: "m.thread", event_id: root } } : {}) })).event_id!;
  const root = await say("Seeds for spring");
  await a.locator(".chat-row", { hasText: "Greenhouse" }).click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(message(a, "Seeds for spring")).toBeVisible({ timeout: 15_000 });
  const line = (i: number) => say(`Line ${i}.\nAnd one more.\nAnd another.`, root);
  await line(0);
  // Beside the chat on a computer, over it on a phone.
  const pane = phone ? a.locator(".screen").last() : a.locator(".info-pane");
  const leave = async () => {
    await (phone ? a.goBack() : pane.getByRole("button", { name: "Back" }).click());
    await expect(a.getByPlaceholder("Reply", { exact: true })).toHaveCount(0);
  };
  const open = () => a.locator(".message", { hasText: "Seeds for spring" }).first().locator(".comments").click({ timeout: 20_000 });
  await open();
  await expect(message(a, "Line 0.")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(1500);
  await leave();
  for (let i = 1; i < 12; i++) await line(i);
  await say("Can you order tomatoes?", root, true);
  for (let i = 12; i < 24; i++) await line(i);
  await say("And basil, please", root, true);
  for (let i = 24; i < 36; i++) await line(i);
  await open();

  const button = pane.getByRole("button", { name: /new mention/ });
  const down = pane.getByRole("button", { name: /newest messages/ });
  await expect(pane.locator(".unread-divider")).toBeInViewport({ timeout: 15_000 });
  await expect(button).toHaveAccessibleName("Go to 2 new mentions", { timeout: 10_000 });
  // The arrow says how much is left in this thread, not in the chat it belongs to.
  await expect(down).toHaveAccessibleName(/, (2\d|3\d) unread$/);
  if (process.env.SHOTS) await a.waitForTimeout(500), await a.screenshot({ path: `${process.env.SHOTS}/thread-at-${phone ? "phone" : server.slice(-4)}.png` });
  await button.click();
  await expect(message(a, "order tomatoes")).toBeInViewport();
  await expect(button).toHaveAccessibleName("Go to 1 new mention");
  await button.click();
  await expect(message(a, "basil, please")).toBeInViewport();
  await expect(button).toHaveCount(0);
  await expect(down).toHaveAccessibleName(/, (\d|1\d) unread$/);
  await down.click();
  await expect(message(a, "Line 35.")).toBeInViewport();

  // Those already seen don't come back.
  await a.waitForTimeout(1500);
  await leave();
  await open();
  await expect(message(a, "Line 35.")).toBeInViewport({ timeout: 20_000 });
  await a.waitForTimeout(1500);
  await expect(button).toHaveCount(0);
}
