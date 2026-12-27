import { expect, test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";

test("a request that died while the app was frozen doesn't hold anything up", async ({ browser }) => {
  const a = await newPage(browser, { serviceWorkers: "block" }); // Otherwise its requests pass the routes below by.
  await signUp(a, uniqueName("rose"));
  let dying = false;
  let died = 0;
  await a.route(/\/sync\?.*since=/, async (route) => {
    if (!dying || Number(new URL(route.request().url()).searchParams.get("timeout")) === 0) return route.continue();
    dying = false;
    died++; // It never gets an answer.
  });
  const create = async (name: string) => {
    await a.getByRole("button", { name: /New message/ }).first().click();
    await a.locator(".row", { hasText: "New group" }).click();
    await a.getByRole("button", { name: "Skip" }).click();
    await a.getByLabel("Group name").fill(name);
    await a.getByRole("button", { name: "Create", exact: true }).click();
  };
  await create("Before");
  await expect(a.locator(".chat-header", { hasText: "Before" })).toBeVisible({ timeout: 15_000 });
  dying = true;
  await a.locator(".composer textarea").fill("The next request for news dies");
  await a.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => died, { timeout: 40_000 }).toBe(1);
  await a.locator(".back-btn").first().click();
  await create("After");
  await expect(a.locator(".chat-header", { hasText: "After" })).toBeVisible({ timeout: 12_000 });

  // The server never shows the chat: the form closes, so nobody makes it a second time.
  await a.locator(".back-btn").first().click();
  let held = 0;
  await a.route(/\/sync\?/, () => void held++);
  await expect.poll(async () => (await a.evaluate(() => void document.dispatchEvent(new Event("visibilitychange"))), held), { intervals: [1500], timeout: 40_000 }).toBeGreaterThan(0);
  await create("Late");
  await expect(a.getByText("the server is slow to show it")).toBeVisible({ timeout: 40_000 });
  await expect(a.getByLabel("Group name")).toHaveCount(0);
});
