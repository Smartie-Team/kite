import { expect, test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";

test("a bad connection at the start doesn't ask for a new recovery key", async ({ browser }) => {
  const a = await newPage(browser, { serviceWorkers: "block" });
  await signUp(a, uniqueName("wes"));
  const banner = a.locator(".banner").filter({ hasNotText: "notifications" });
  await expect(banner).toHaveCount(0);
  const backup = /room_keys\/version/;
  let cut = 0;
  await a.route(backup, (r) => (cut++, r.abort()));
  await a.reload();
  await expect.poll(() => cut, { timeout: 20_000 }).toBeGreaterThan(1);
  await a.waitForTimeout(1500);
  await expect(banner).toHaveCount(0);
  await a.unroute(backup);
  await a.locator(".tab-bar").getByText("Settings").click();
  await a.locator(".row", { hasText: "Privacy and security" }).click();
  await expect(a.locator(".row", { hasText: "Encryption" }).last()).toContainText("Ready", { timeout: 20_000 });
});

test("a restart right after signing up doesn't ask for a new recovery key", async ({ browser }) => {
  const a = await newPage(browser, { serviceWorkers: "block" });
  await signUp(a, uniqueName("wren"));
  await expect(a.locator(".tab-bar")).toBeVisible();
  await a.waitForTimeout(3000); // Long enough for the first save, which has no key yet.
  // What was saved is older than the key, and the news from the server takes its time.
  let held = 0;
  await a.route(/\/sync\?/, async (route) => {
    held++;
    await new Promise((r) => setTimeout(r, 5000));
    await route.continue().catch(() => undefined);
  });
  const asked = a.waitForResponse(/room_keys\/version/, { timeout: 20_000 });
  await a.reload();
  await asked;
  const banner = a.locator(".banner").filter({ hasNotText: "notifications" });
  for (let i = 0; i < 16; i++) {
    await expect(banner).toHaveCount(0);
    await a.waitForTimeout(500);
  }
  expect(held).toBeGreaterThan(0);
  await a.locator(".tab-bar").getByText("Settings").click();
  await a.locator(".row", { hasText: "Privacy and security" }).click();
  await expect(a.locator(".row", { hasText: "Encryption" }).last()).toContainText("Ready", { timeout: 20_000 });
});
