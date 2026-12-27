import { expect, test, type Locator } from "@playwright/test";
import { drag, lift, newPage, signUp, uniqueName } from "./helpers";

const x = (row: Locator) => row.locator(".swipe-content").evaluate((el) => Math.round(new DOMMatrix(getComputedStyle(el).transform).m41));

test("chats swipe open, run their button on a long swipe, and only one is open at a time", async ({ browser }) => {
  const a = await newPage(browser);
  await signUp(a, uniqueName("yara"));
  for (const name of ["First", "Second"]) {
    await a.getByRole("button", { name: /New message/ }).first().click();
    await a.locator(".row", { hasText: "New group" }).click();
    await a.getByRole("button", { name: "Skip" }).click();
    await a.getByLabel("Group name").fill(name);
    await a.getByRole("button", { name: "Create", exact: true }).click();
    await expect(a.locator(".chat-header", { hasText: name })).toBeVisible({ timeout: 15_000 });
    await a.locator(".back-btn").first().click();
  }
  await a.waitForTimeout(600);
  const [first, second] = [a.locator(".swipe-row:visible", { hasText: "First" }), a.locator(".swipe-row:visible", { hasText: "Second" })];

  await drag(first, 340, 200);
  await expect.poll(() => x(first)).toBe(-190);
  await expect(first.getByRole("button", { name: "Archive" })).toBeVisible();
  await drag(second, 340, 200);
  await expect.poll(() => x(second)).toBe(-190);
  await expect.poll(() => x(first)).toBe(0);
  await second.getByRole("button", { name: "Mute" }).click();
  await expect.poll(() => x(second)).toBe(0);
  await expect(second.locator(".chat-row")).toContainText("Second");

  // A long swipe to the right marks as unread. Going back before letting go changes nothing.
  await drag(first, 40, 330, { hold: true });
  await expect.poll(() => x(first)).toBeGreaterThan(280);
  await lift(first);
  await expect(first.locator(".badge")).toBeVisible();
  await expect.poll(() => x(first)).toBe(0);

  await drag(first, 340, 330, { dy: 60 });
  expect(await x(first)).toBe(0);
});
