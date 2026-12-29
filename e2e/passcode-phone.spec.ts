import { expect, test, type Page } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { asIphone } from "./ios";
import { isIn, locked, menu, openPasscode } from "./passcodes";

const tap = async (page: Page, code: string) => {
  for (const d of code) await page.locator(".keypad").getByRole("button", { name: d, exact: true }).click();
};

test("on a phone there are keys for a passcode, and Face ID opens the account someone chose", async ({ browser }) => {
  test.setTimeout(150_000);
  const page = await newPage(browser);
  // As tall as a real iPhone. The one Playwright knows has lost the height of Safari's bars.
  await page.setViewportSize({ width: 393, height: 852 });
  await asIphone(page, { face: true });
  const [first, second] = [uniqueName("work"), uniqueName("home")];
  await signUp(page, first);
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "Add account" }).click();
  await expect(page.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  await signUp(page, second);
  await openPasscode(page);
  if (process.env.SHOTS) await page.waitForTimeout(600), await page.screenshot({ path: `${process.env.SHOTS}/code-intro.png` });
  await page.getByRole("button", { name: "Set a passcode" }).click();
  if (process.env.SHOTS) await page.waitForTimeout(600), await page.screenshot({ path: `${process.env.SHOTS}/code-new.png` });
  // The keys are where a thumb is, not at the top of an empty screen, and stay there while someone types.
  const keys = async () => (await page.locator(".keypad").boundingBox())!;
  const at = await keys();
  expect(852 - at.y - at.height).toBeLessThan(140);
  // Another kind, and back.
  await page.getByRole("button", { name: "Passcode options" }).click();
  await menu(page, "Letters and digits");
  await expect(page.locator(".keypad")).toHaveCount(0);
  await page.getByRole("button", { name: "Passcode options" }).click();
  await menu(page, "4 digits");
  await expect(page.locator(".code-dots i")).toHaveCount(4);
  await tap(page, "1357");
  await expect(page.getByText("Enter it again")).toBeVisible();
  expect((await keys()).y).toBe(at.y);
  await tap(page, "13");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.locator(".code-dots i[data-on]")).toHaveCount(1);
  await tap(page, "357");
  await expect(page.locator(".row", { hasText: "Change passcode" })).toBeVisible({ timeout: 10_000 });
  if (process.env.SHOTS) await page.waitForTimeout(600), await page.screenshot({ path: `${process.env.SHOTS}/code-settings.png` });

  await page.getByRole("switch", { name: "Unlock with Face ID" }).click();
  await page.locator(".row", { hasText: "Face ID opens" }).click();
  await menu(page, new RegExp(first));
  await expect(page.locator(".row", { hasText: "Face ID opens" })).toContainText(first);
  await page.reload();
  await isIn(page, first);

  // It doesn't know the face, so the passcode has to do. With one for all accounts, the last one used opens.
  await page.addInitScript(() => ((window as unknown as { phone: { face: boolean } }).phone.face = false));
  await page.locator(".row", { hasText: `@${second}:` }).click();
  await isIn(page, second);
  await page.reload();
  await locked(page);
  if (process.env.SHOTS) await page.waitForTimeout(600), await page.screenshot({ path: `${process.env.SHOTS}/code-lock.png` });
  await tap(page, "1111");
  await expect(page.getByText("Wrong passcode")).toBeVisible();
  await tap(page, "1357");
  await isIn(page, second);
});
