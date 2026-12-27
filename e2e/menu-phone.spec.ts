import { expect, test } from "@playwright/test";
import { hold, message, newPage, signUp, startChat, uniqueName } from "./helpers";

test("a held message rises with its menu, and a restart comes back to the same place", async ({ browser }) => {
  const [aName, bName] = [uniqueName("ivy"), uniqueName("jack")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  const say = async (p: typeof a, text: string) => (await p.locator(".composer textarea").last().fill(text), await p.getByRole("button", { name: "Send", exact: true }).click());
  await say(a, "Shall we meet at noon?");
  await say(b, "Noon works");
  await expect(message(a, "Noon works")).toBeVisible({ timeout: 15_000 });

  const row = a.locator(".timeline .message", { hasText: "Shall we meet" });
  const lifted = a.locator(".lifted");
  await hold(row.locator(".bubble-wrap"), 600);
  await expect(lifted.locator(".lifted-thing")).toContainText("Shall we meet at noon?");
  await expect(row.locator(".bubble-wrap")).toHaveCSS("visibility", "hidden");
  await a.waitForTimeout(450);
  const at = async (sel: string) => (await lifted.locator(sel).boundingBox())!;
  const [bar, thing, list] = [await at(".reaction-bar"), await at(".lifted-thing"), await at(".menu")];
  expect(bar.y + bar.height).toBeLessThanOrEqual(thing.y);
  expect(thing.y + thing.height).toBeLessThanOrEqual(list.y);
  expect(list.y + list.height).toBeLessThanOrEqual(a.viewportSize()!.height);

  // Rare actions wait behind "More".
  await expect(a.getByRole("menuitem", { name: "Copy link" })).toHaveCount(0);
  await a.getByRole("menuitem", { name: "More" }).click();
  await expect(a.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
  await a.getByRole("menuitem", { name: "Back" }).click();
  await expect(a.getByRole("menuitem", { name: "Reply", exact: true })).toBeVisible();

  await lifted.locator(".reaction-bar button").first().click();
  await expect(lifted).toHaveCount(0);
  await expect(row.locator(".bubble-wrap")).toHaveCSS("visibility", "visible");
  await expect(message(b, "Shall we meet").locator(".reaction")).toBeVisible({ timeout: 15_000 });

  // A tap beside the menu closes it.
  await hold(row.locator(".bubble-wrap"), 600);
  await a.waitForTimeout(400);
  await a.mouse.click(8, 300);
  await expect(lifted).toHaveCount(0);

  for (let i = 0; i < 24; i++) await say(b, `Line ${i}`);
  await expect(message(a, "Line 23")).toBeVisible({ timeout: 15_000 });
  await a.locator(".timeline").evaluate((el) => (el.scrollTop = -el.scrollHeight));
  await a.waitForTimeout(400);
  await expect(row).toBeInViewport();
  await a.reload();
  await expect(a.locator(".chat-header", { hasText: bName })).toBeVisible({ timeout: 30_000 });
  await expect(row).toBeInViewport({ timeout: 15_000 });
  // After a long while it starts with the list.
  await a.evaluate(() => addEventListener("pagehide", (e) => e.stopImmediatePropagation(), true));
  await a.addInitScript(() => {
    const p = JSON.parse(localStorage.getItem("kite.place") ?? "{}");
    localStorage.setItem("kite.place", JSON.stringify({ ...p, at: Date.now() - 3 * 60 * 60_000 }));
  });
  await a.reload();
  await expect(a.locator(".chat-row").first()).toBeVisible({ timeout: 30_000 });
  await expect(a.locator(".chat-header")).toHaveCount(0);
});
