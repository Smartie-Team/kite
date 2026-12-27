import { expect, test } from "@playwright/test";
import { hold, newPage, signUp, startChat, uniqueName } from "./helpers";

test("a tap beside the menu of a chat closes it, and opens no chat", async ({ browser }) => {
  const [aName, bName] = [uniqueName("lena"), uniqueName("marc")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await a.getByRole("button", { name: /^Back/ }).click();
  await expect(a.locator(".screen")).toHaveCount(0);
  const row = a.locator(".chat-row", { hasText: bName });
  const box = (await row.boundingBox())!;
  const [x, y] = [box.x + 4, box.y + box.height / 2];
  const menu = a.locator(".menu-scrim");
  const open = async () => {
    await hold(row, 600);
    await expect(a.locator(".chat-peek")).toBeVisible();
    await a.waitForTimeout(400);
    // The row lies right under the place that's about to be tapped.
    expect(await a.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.className, [x, y])).toMatch(/menu-(scrim|wrap)/);
  };

  await open();
  await a.touchscreen.tap(x, y);
  await expect(menu).toHaveCount(0);
  await expect(a.locator(".screen")).toHaveCount(0);

  // iOS sends the click although the touch was handled, and only once the menu lets it through.
  await open();
  await menu.evaluate((el) => {
    for (const type of ["touchstart", "touchend"]) el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: [], changedTouches: [] }));
  });
  await a.mouse.click(x, y);
  await expect(menu).toHaveCount(0);
  await a.waitForTimeout(400);
  await expect(a.locator(".screen")).toHaveCount(0);

  // The next tap counts again, however soon it comes.
  await open();
  await a.touchscreen.tap(x, y);
  await a.waitForTimeout(60);
  await a.touchscreen.tap(box.x + box.width / 2, y);
  await expect(a.locator(".screen .composer")).toBeVisible();
});
