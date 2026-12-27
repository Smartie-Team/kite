import { devices, expect, test } from "@playwright/test";
import { drag, hold, message, newPage, openMenuOf, send, signUp, uniqueName } from "./helpers";

test("on a phone the inbox is read with swipes, and a chat's name stays on top", async ({ browser }) => {
  test.setTimeout(150_000);
  const [aName, bName] = [uniqueName("lea"), uniqueName("finn")];
  const [a, b] = [await newPage(browser, devices["iPhone 15"]), await newPage(browser, { ...devices["Desktop Safari"], isMobile: false, hasTouch: false })];
  await a.addInitScript(() => document.addEventListener("DOMContentLoaded", () => (document.documentElement.dataset.platform = "ios")));
  await signUp(a, aName);
  await signUp(b, bName);
  const shot = async (n: string) => process.env.SHOTS && (await a.waitForTimeout(500), await a.screenshot({ path: `${process.env.SHOTS}/${n}.png` }));
  await b.getByRole("button", { name: /New message/ }).first().click();
  await b.locator(".row", { hasText: "New group" }).click();
  await b.locator(".people-picker input").fill(`@${aName}:localhost`);
  await b.locator(".people-picker .row", { hasText: aName }).first().click();
  await b.getByRole("button", { name: "Next" }).click();
  await b.getByLabel("Group name").fill("House");
  await b.getByRole("button", { name: "Create", exact: true }).click();
  await a.locator(".chat-row:visible", { hasText: "House" }).click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(a.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await a.goBack();
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Inbox/ }).click();

  const topics = ["The roof leaks", "New curtains", "Keys for the cellar", "Who feeds the cat?", "Paint for the hall", "Bikes in the yard", "The bell is silent", "A lamp for the stairs", "Rubbish on Tuesday"];
  for (const t of topics) {
    await send(b, t);
    await openMenuOf(b, t);
    await b.getByRole("menuitem", { name: "Reply in thread" }).click();
    await send(b, `About it: ${t}`);
    await expect(message(b, `About it: ${t}`).getByRole("img", { name: "Sent" })).toBeVisible();
    await b.locator(".info-pane").getByRole("button", { name: "Back" }).click();
    await expect(b.locator(".info-pane")).toHaveCount(0);
  }
  const head = a.locator(".inbox-head:visible");
  const rows = a.locator(".inbox .thread-row:visible");
  await expect(rows).toHaveCount(10, { timeout: 20_000 });
  await expect(head.locator(".badge")).toHaveText("18");
  await shot("p1");

  // The chat's name stays while its threads scroll by.
  await a.locator(".pane .thread-list:visible").evaluate((el) => (el.scrollTop = 200));
  await expect(head).toBeInViewport({ ratio: 1 });
  await shot("p2");
  await a.locator(".pane .thread-list:visible").evaluate((el) => (el.scrollTop = 0));

  // A long swipe marks a thread as read. A tap on the number only opens, because fingers miss.
  await drag(rows.nth(1), 20, 340);
  await expect(rows).toHaveCount(9, { timeout: 15_000 });
  await expect(rows.nth(1)).toContainText("A lamp for the stairs");

  // Opening one and coming back leaves the rest where it was.
  await rows.nth(2).click();
  await expect(a.locator(".message", { hasText: "About it: The bell" })).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(700);
  await a.goBack();
  await expect(rows).toHaveCount(8, { timeout: 15_000 });

  // Holding a thread shows it above its menu, as with chats, and that reads nothing.
  await hold(rows.nth(1), 600);
  const peek = a.locator(".chat-peek");
  await expect(peek.locator("header")).toContainText("A lamp for the stairs");
  await expect(peek.locator("header")).toContainText("House");
  await expect(peek.locator(".message", { hasText: "About it: A lamp" })).toBeVisible({ timeout: 15_000 });
  await expect(peek.locator(".message", { hasText: "Bikes" })).toHaveCount(0);
  await expect(peek.locator(".timeline")).toHaveCSS("overflow-y", "auto");
  await shot("p5");
  // A tap anywhere beside it closes it: next to the menu, which is narrower than the preview, and at the very edge.
  const menu = (await a.locator(".menu").boundingBox())!;
  await a.touchscreen.tap(menu.x + menu.width + 30, menu.y + menu.height / 2);
  await expect(peek).toHaveCount(0);
  await expect(rows).toHaveCount(8);
  await a.waitForTimeout(500);
  await hold(rows.nth(1), 600);
  await expect(peek).toBeVisible();
  await a.touchscreen.tap(200, a.viewportSize()!.height - 3);
  await expect(peek).toHaveCount(0);
  await a.waitForTimeout(500);
  await hold(rows.nth(1), 600);
  await expect(peek).toBeVisible();
  await a.waitForTimeout(400);
  await peek.click();
  await expect(a.locator(".screen .message", { hasText: "About it: A lamp" })).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(700);
  await a.goBack();
  await expect(rows).toHaveCount(7, { timeout: 15_000 });

  await hold(head, 600);
  await shot("p3");
  await a.getByRole("menuitem", { name: "Mark all as read" }).click();
  await expect(a.getByText("You've read everything")).toBeVisible({ timeout: 20_000 });
  await shot("p4");
});
