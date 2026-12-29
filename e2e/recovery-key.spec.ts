import { expect, test, type Page } from "@playwright/test";
import { newPage, PASSWORD, signIn, uniqueName } from "./helpers";

/** Signs up with a server that takes its time, as far as the first screen. */
export async function slowSignUp(page: Page, name: string, ms: number): Promise<void> {
  await page.route(/account_data\/m\.|device_signing|room_keys/, async (route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.continue().catch(() => undefined);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Homeserver").fill("localhost");
  await page.getByLabel(/^Username/).fill(name);
  await page.locator("input[name=password]").fill(PASSWORD);
  await page.getByLabel("Repeat password").fill(PASSWORD);
  await page.locator("form button[type=submit]").click();
  await expect(page.locator(".tab-bar")).toBeVisible({ timeout: 30_000 });
}

test("there's only ever one recovery key, whatever someone taps while Kite makes it, and it survives a restart", async ({ browser }) => {
  test.setTimeout(150_000);
  const [a, b] = [await newPage(browser), await newPage(browser)];
  const name = uniqueName("keys");
  await slowSignUp(a, name, 400);
  // Kite is at it by itself, so nothing asks for a second one meanwhile.
  const key = a.locator(".recovery-key");
  const offers = a.locator(".banner", { hasText: /Finish setting up|Save a recovery key/ });
  for (let i = 0; i < 300 && !(await key.isVisible()); i++) {
    if (await offers.isVisible()) await offers.click({ timeout: 500 }).catch(() => undefined);
    await a.waitForTimeout(50);
  }
  await expect(key).toBeVisible({ timeout: 30_000 });
  const first = await key.innerText();
  await a.waitForTimeout(12_000);
  expect(await key.innerText()).toBe(first);

  // Nobody has written it down yet, so it's still there when Kite starts again.
  await a.unrouteAll({ behavior: "ignoreErrors" });
  await a.reload();
  await expect(key).toHaveText(first, { timeout: 30_000 });
  await a.getByText("I've saved it").click();
  await a.getByRole("button", { name: "Done" }).click();
  await a.reload();
  await expect(a.locator(".tab-bar")).toBeVisible({ timeout: 30_000 });
  await a.waitForTimeout(3000);
  await expect(key).toHaveCount(0);

  // And it's the one that works.
  await signIn(b, name);
  await b.getByText("Verify this device").first().click({ timeout: 30_000 });
  await b.getByRole("button", { name: "Use recovery key" }).click();
  await b.locator(".dialog input").fill(first);
  await b.getByRole("button", { name: "Unlock history" }).click();
  await expect(b.locator(".dialog")).toHaveCount(0, { timeout: 30_000 });
});
