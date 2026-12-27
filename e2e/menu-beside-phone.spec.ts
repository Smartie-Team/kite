import { devices, expect, test } from "@playwright/test";
import { hold, newPage, signUp, uniqueName } from "./helpers";

test("a tap beside a menu with a heading closes it, and the choice works after a restart", async ({ browser }) => {
  const page = await newPage(browser, devices["iPhone 15"]);
  await page.addInitScript(() => addEventListener("DOMContentLoaded", () => void (document.documentElement.dataset.platform = "ios")));
  await signUp(page, uniqueName("dora"));
  await page.getByRole("button", { name: /New message/ }).first().tap();
  await page.locator(".row", { hasText: "New group" }).tap();
  await page.getByRole("button", { name: /Next|Skip/ }).tap();
  await page.getByLabel("Group name").fill("Driver");
  await page.getByRole("button", { name: "Create" }).tap();
  await expect(page.locator(".chat-peer")).toContainText("Driver", { timeout: 15_000 });

  const scrim = page.locator(".menu-scrim");
  const history = page.locator(".row", { hasText: "History for new members" });
  await page.locator(".chat-peer").tap();
  await page.getByRole("button", { name: "Edit", exact: true }).tap();
  await history.tap();
  await expect(page.getByRole("menuitem", { name: "Hidden" })).toBeVisible();
  await page.touchscreen.tap(200, 120);
  await expect(scrim).toHaveCount(0);

  await page.reload();
  await expect(history).toBeVisible({ timeout: 20_000 });
  await history.tap();
  await page.getByRole("menuitem", { name: "Hidden" }).tap();
  await expect(history).toContainText("Hidden", { timeout: 10_000 });

  // The preview of a chat opens the same kind of menu.
  for (let i = 0; i < 3; i++) await page.goBack();
  await hold(page.locator(".chat-row:visible", { hasText: "Driver" }), 600);
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  await page.touchscreen.tap(200, 20);
  await expect(scrim).toHaveCount(0);
});
