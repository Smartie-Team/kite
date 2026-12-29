import { expect, test, type Page } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { asIphone } from "./ios";

const pushed = (page: Page, left?: number) => page.evaluate((n) => (window as unknown as { kiteBackground: { pushed(left?: number): Promise<void> } }).kiteBackground.pushed(n), left);

test("what's unread in the other account shows on the Settings tab and beside its name, until it's read", async ({ browser }) => {
  test.setTimeout(90_000);
  const page = await newPage(browser);
  await asIphone(page);
  await signUp(page, uniqueName("work"));
  const tab = page.locator(".tab-bar button", { hasText: "Settings" });
  await expect(tab.locator(".badge")).toHaveCount(0, { timeout: 20_000 });
  // Another account of the same person. A push for it arrived, and the notification extension wrote down how many are unread.
  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem("kite.accounts")!) as object[];
    localStorage.setItem("kite.accounts", JSON.stringify([...all, { userId: "@home:localhost", deviceId: "D", baseUrl: "http://localhost:8008", displayName: "Home", pushTag: "tag-home" }]));
    localStorage.setItem("phone.kite.count.tag-home", "3");
  });
  await pushed(page);
  await expect(tab.locator(".badge")).toHaveText("3");
  await tab.click();
  await expect(page.locator(".row", { hasText: "@home:localhost" }).locator(".badge")).toHaveText("3");
  // Read on another device: that push says only how many are left.
  await pushed(page, 0);
  await expect(tab.locator(".badge")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("phone.kite.count.tag-home"))).toBe("0");
});

test("a chat background can be any colour, and by night it's a dark shade of it", async ({ browser }) => {
  const page = await newPage(browser);
  await asIphone(page);
  await signUp(page, uniqueName("nela"));
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "Appearance" }).click();
  await page.getByRole("radio", { name: "Light" }).click();
  await page.getByLabel("Background colour").fill("#c0ffee");
  const preview = page.locator(".theme-preview");
  await expect(preview).toHaveAttribute("data-wallpaper", "custom");
  const shade = () => preview.evaluate((el) => getComputedStyle(el).getPropertyValue("--wp1").trim());
  expect(await shade()).toBe("#c0ffee");
  if (process.env.SHOTS) await page.getByLabel("Background colour").scrollIntoViewIfNeeded(), await page.screenshot({ path: `${process.env.SHOTS}/colour.png` });
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect.poll(async () => parseInt((await shade()).slice(3, 5), 16)).toBeLessThan(70);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/colour-dark.png` });
});
