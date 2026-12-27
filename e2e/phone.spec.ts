import { devices, expect, test } from "@playwright/test";
import { drag, lift, message, newPage, signUp, startChat, uniqueName } from "./helpers";

test("one screen at a time, with browser back", async ({ browser }) => {
  const phone = devices["iPhone 15"];
  const [aName, bName] = [uniqueName("pam"), uniqueName("quin")];
  const [a, b] = [await newPage(browser, phone), await newPage(browser, phone)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await a.locator(".composer textarea").fill("From my phone");
  await a.locator(".send-btn").click();
  await expect(message(b, "From my phone")).toBeVisible();
  await a.locator(".chat-peer").click();
  await expect(a.locator(".hero")).toBeVisible();
  await a.goBack();
  await expect(a.locator(".hero")).toHaveCount(0);
  await a.goBack();
  await expect(a.locator(".screen")).toHaveCount(0);
  await expect(a.locator(".tab-bar")).toBeVisible();
  await b.locator(".composer textarea").fill("Unread for you");
  await b.locator(".send-btn").click();
  await expect(a.locator(".chat-row:visible .badge")).toHaveText("1");

  // Back works from the middle of the screen, and the list below moves along with the finger.
  await a.locator(".chat-row:visible", { hasText: bName }).click();
  const theirs = message(a, "Unread for you");
  await expect(theirs).toBeVisible();
  const timeline = a.locator(".timeline");
  await drag(timeline, 100, 250, { hold: true });
  await a.waitForTimeout(200);
  const shift = await a.locator(".mobile-root").evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41 / el.clientWidth);
  expect(shift).toBeGreaterThan(-0.28);
  expect(shift).toBeLessThan(-0.1);
  // Let go at rest before the middle, and the chat stays.
  await lift(timeline);
  await expect(a.locator(".screen")).toHaveCount(1);
  await expect(a.locator(".screen")).toHaveCSS("transform", /none|matrix\(1, 0, 0, 1, 0, 0\)/);
  // A vertical drag and one that starts in the text field don't go back.
  await drag(timeline, 200, 230, { dy: 200 });
  await drag(a.locator(".composer textarea"), 60, 260);
  await expect(a.locator(".screen")).toHaveCount(1);

  // A short swipe left on their message replies. The same distance on your own doesn't, and a longer one does.
  await drag(theirs, 200, 148);
  await expect(a.locator(".composer-context")).toContainText("Unread for you");
  await a.locator(".composer-context button").last().click();
  await expect(a.locator(".composer-context")).toHaveCount(0);
  await drag(message(a, "From my phone"), 300, 248);
  await expect(a.locator(".composer-context")).toHaveCount(0);
  await drag(message(a, "From my phone"), 300, 230);
  await expect(a.locator(".composer-context")).toContainText("From my phone");

  await drag(timeline, 100, 340);
  await expect(a.locator(".screen")).toHaveCount(0);
  await expect(a.locator(".mobile-root")).toHaveCSS("transform", "none");
});
