import { expect, test } from "@playwright/test";
import { message, newPage, send, signUp, uniqueName } from "./helpers";

test("Saved Messages aren't made a second time by a device that doesn't know of them yet", async ({ browser }) => {
  const page = await newPage(browser, { serviceWorkers: "block" }); // Otherwise its requests pass the route below by.
  // It never notices that it's being left, so it doesn't store the new chat. A crash is like that too.
  await page.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", { get: () => "visible" });
    Object.defineProperty(document, "hidden", { get: () => false });
  });
  await signUp(page, uniqueName("rose"));
  const open = async () => {
    await page.locator(".tab-bar").getByText("Settings").click();
    await page.locator(".row", { hasText: "Saved Messages" }).click();
  };
  await open();
  await expect(page.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await send(page, "Buy bread");
  await expect(message(page, "Buy bread").locator(".checks:not(.sending)")).toBeVisible({ timeout: 15_000 });
  let made = 0;
  page.on("request", (r) => void (/\/createRoom/.test(r.url()) && made++));
  await page.route(/\/sync\?/, async (route) => {
    await new Promise((r) => setTimeout(r, 2500));
    await route.continue().catch(() => undefined);
  });
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await open();
  await expect(message(page, "Buy bread")).toBeVisible({ timeout: 20_000 });
  expect(made).toBe(0);
  await expect(page.locator(".chat-row", { hasText: "Saved Messages" })).toHaveCount(1);
});
