import { expect, test } from "@playwright/test";
import { newPage, PASSWORD, signUp, uniqueName } from "./helpers";

const SERVER = "localhost:8008";
/** A chat where nearly everything is said in threads: the server sends all those replies along with the few messages of the chat itself. */
test("a chat with busy threads shows its messages at once", async ({ browser }) => {
  test.setTimeout(150_000);
  const name = uniqueName("omar");
  const page = await newPage(browser, { serviceWorkers: "block" });
  await signUp(page, name);
  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const headers = { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const res = await fetch(`http://${SERVER}/_matrix/client/v3${path}`, { method, headers, body: JSON.stringify(body) });
    expect(res.ok, `${method} ${path}`).toBe(true);
    return (await res.json()) as Record<string, string>;
  };
  const bot = (await call("POST", "/register", "", { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } })).access_token!;
  const room = encodeURIComponent((await call("POST", "/createRoom", bot, { name: "Shipyard", preset: "private_chat", invite: [`@${name}:localhost`] })).room_id!);
  await call("PUT", `/profile/${encodeURIComponent((await call("GET", "/account/whoami", bot)).user_id!)}/displayname`, bot, { displayname: "Harbour master" });
  let n = 0;
  const say = async (body: string, root?: string) =>
    (await call("PUT", `/rooms/${room}/send/m.room.message/${n++}`, bot, { msgtype: "m.text", body, ...(root ? { "m.relates_to": { rel_type: "m.thread", event_id: root } } : {}) })).event_id!;
  const row = page.locator(".chat-row", { hasText: "Shipyard" });
  await row.click({ timeout: 20_000 });
  await page.getByRole("button", { name: /^Join/ }).click();
  await expect(page.locator(".composer")).toBeVisible({ timeout: 15_000 });
  const roots: string[] = [];
  for (let i = 0; i < 12; i++) roots.push(await say(`Topic ${i}`));
  for (let i = 0; i < 230; i++) await say(`Answer ${i}`, roots[i % 12]);
  await expect(page.locator(".message", { hasText: /Topic 11/ }).last()).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(12_000); // Kept on the device by now.
  await page.locator(".back-btn").first().click();

  await page.goto("about:blank");
  const asked: string[] = [];
  // As far away as a server is for a phone.
  await page.route(/_matrix\/client\/.*(messages|relations|context|threads|event)/, async (route) => {
    const url = new URL(route.request().url());
    asked.push(`${Date.now() - from} ${url.pathname.split("/").slice(-3).join("/").slice(-50)} ${url.searchParams.get("limit") ?? ""}`);
    await new Promise((r) => setTimeout(r, 400));
    await route.continue().catch(() => undefined);
  });
  let from = Date.now();
  await page.goto("/");
  await expect(row).toBeVisible({ timeout: 20_000 });
  // Straight away, before anything could be loaded in the background.
  asked.push("OPEN");
  from = Date.now();
  await row.click();
  await expect(page.locator(".message", { hasText: /Topic 11/ }).last()).toBeInViewport({ timeout: 30_000 });
  const first = Date.now() - from;
  await expect(page.locator(".message", { hasText: /Topic 0/ })).not.toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator(".message", { hasText: /Topic 0/ }).first()).toBeVisible();
  await expect(page.locator(".timeline").getByText("Harbour master").first()).toBeVisible();
  await expect(page.locator(".message", { hasText: /Topic 0/ }).locator(".comments").first()).toContainText("20");
  expect(first).toBeLessThan(1000);
});
