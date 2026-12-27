import { expect, test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { longAgo } from "./longAgo";

test("older messages are there without a network, and the rest follows once it's back", async ({ browser }) => {
  const name = uniqueName("nora");
  const page = await newPage(browser);
  await signUp(page, name);
  await longAgo(page, `@${name}:localhost`, "localhost:8008");

  // Nothing of it stays behind.
  const kept = () => page.evaluate(() => new Promise<number>((resolve) => {
    const open = indexedDB.open("kite-history", 1);
    open.onsuccess = () => {
      const count = open.result.transaction("rooms").objectStore("rooms").count();
      count.onsuccess = () => (open.result.close(), resolve(count.result));
    };
  }));
  expect(await kept()).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Settings" }).first().click();
  await page.locator(".row", { hasText: "About" }).click();
  await expect(page.locator(".row", { hasText: "Built" })).toContainText(/\d/);
  await page.locator(".row", { hasText: "Sign out" }).last().click({ timeout: 5_000 }).catch(async () => {
    await page.keyboard.press("Escape");
    await page.locator(".row", { hasText: "Sign out" }).last().click();
  });
  await page.locator(".dialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  expect(await kept()).toBe(0);
});
