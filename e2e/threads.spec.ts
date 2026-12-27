import { expect, test } from "@playwright/test";
import { message, newPage, send, signIn, signUp, startChat, uniqueName, openMenuOf } from "./helpers";

test("older threads come from the server on a new device", async ({ browser }) => {
  const aName = uniqueName("sam");
  const a = await newPage(browser);
  await signUp(a, aName);
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New channel" }).click();
  await a.getByRole("button", { name: "Create a channel" }).click();
  await a.getByLabel("Channel name").fill("Old talks");
  await a.locator(".row", { hasText: "Public" }).click();
  await a.getByRole("button", { name: "Next" }).click();
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await expect(a.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await send(a, "First topic");
  await expect(message(a, "First topic").getByRole("img", { name: "Sent" })).toBeVisible();
  await openMenuOf(a, "First topic");
  await a.getByRole("menuitem", { name: "Reply in thread" }).click();
  await send(a, "An early answer");
  await expect(a.locator(".timeline .message", { hasText: "An early answer" })).toBeVisible();
  await a.locator(".info-pane").getByRole("button", { name: "Back" }).click();
  await expect(a.locator(".info-pane")).toHaveCount(0);
  for (let i = 0; i < 30; i++) await send(a, `Later news ${i}`);
  await expect(message(a, "Later news 29")).toBeVisible();
  await a.waitForTimeout(1500);

  const c = await newPage(browser, { serviceWorkers: "block" });
  await signIn(c, aName);
  await expect(c.locator(".chat-row", { hasText: "Old talks" })).toBeVisible({ timeout: 30_000 });
  await c.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Inbox/ }).click();
  await c.getByRole("tab", { name: "Recent" }).click();
  const row = c.locator(".thread-row", { hasText: "First topic" });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click();
  await expect(c.locator(".info-pane .message", { hasText: "An early answer" })).toBeVisible({ timeout: 20_000 });

  // Next time it's there from the start, before the server has said anything.
  await c.route(/\/v1\/rooms\/[^/]+\/threads/, () => undefined);
  await c.reload();
  // Kite comes back to the list of threads, where it was.
  await expect(c.getByRole("heading", { name: "Inbox" })).toBeVisible({ timeout: 20_000 });
  await c.getByRole("tab", { name: "Recent" }).click();
  await expect(row).toBeVisible({ timeout: 1000 });
});

test("a thread that couldn't load without a network loads once there is one", async ({ browser }) => {
  const [aName, bName] = [uniqueName("ivo"), uniqueName("jana")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await send(b, "Where to?");
  await openMenuOf(b, "Where to");
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  await send(b, "To the lake");
  await expect(a.locator(".comments")).toContainText("1 reply", { timeout: 15_000 });
  await a.waitForTimeout(1200);

  a.removeAllListeners("pageerror"); // The SDK throws when its own requests fail.
  await a.route(/\/relations\//, (r) => r.abort());
  await a.reload();
  await a.locator(".chat-row", { hasText: bName }).click({ timeout: 20_000 });
  await expect(a.locator(".comments")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(1500);
  await a.unroute(/\/relations\//);
  await a.locator(".comments").click();
  await expect(a.locator(".info-pane .message", { hasText: "To the lake" })).toBeVisible({ timeout: 15_000 });
});

test("several answers in a row all arrive, however slow the network is", async ({ browser }) => {
  const [aName, bName] = [uniqueName("mira"), uniqueName("theo")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await send(b, "What do we bring?");
  await openMenuOf(b, "What do we bring");
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  await send(b, "Bread");
  await expect(a.locator(".comments")).toContainText("1 reply", { timeout: 15_000 });
  await b.route("**/send/**", async (r) => (await b.waitForTimeout(900), await r.continue()));
  for (const t of ["Cheese", "Olives", "Water"]) await send(b, t);
  await expect(a.locator(".comments")).toContainText("4 replies", { timeout: 20_000 });
  await expect(b.getByText("Not sent")).toHaveCount(0);
  await a.locator(".comments").click();
  await expect(a.locator(".info-pane .message", { hasText: /Bread|Cheese|Olives|Water/ })).toHaveText([/Bread/, /Cheese/, /Olives/, /Water/], { timeout: 15_000 });
});
