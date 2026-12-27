import { expect, test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";

test("the About page names the licence and everything the app is made with", async ({ browser }) => {
  const page = await newPage(browser);
  await signUp(page, uniqueName("ada"));
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "About Kite" }).click();
  await expect(page.getByText("GNU General Public License")).toBeVisible();
  await expect(page.locator(".row", { hasText: "tinyasr" })).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/about.png` });
  await page.locator(".row", { hasText: "Libraries" }).click();
  await expect(page.locator(".licences")).toContainText("matrix-js-sdk");
  await expect(page.locator(".licences")).toContainText("Apache");
});
