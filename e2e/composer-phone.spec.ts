import { expect, test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";

const LONG = "The market opens at nine, so let's meet at the gate a little earlier. Bring the big basket, two jars and the list from last week. If it rains we go to the covered hall instead, and the soup can wait until the evening when everyone is home.";

test("a long text gets the whole width, and can fill the screen", async ({ browser }) => {
  const a = await newPage(browser);
  await signUp(a, uniqueName("nela"));
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: "Skip" }).click();
  await a.getByLabel("Group name").fill("Market");
  await a.getByRole("button", { name: "Create", exact: true }).click();
  const field = a.locator(".composer textarea").last();
  await expect(field).toBeVisible({ timeout: 15_000 });
  const box = async () => (await field.boundingBox())!;
  const narrow = (await box()).width;
  await field.fill("Short");
  expect((await box()).width).toBeLessThan(narrow + 5);
  await field.fill(LONG);
  await expect.poll(async () => (await box()).width).toBeGreaterThan(a.viewportSize()!.width - 40);
  // Nothing lies over the text.
  const attach = (await a.getByRole("button", { name: "Attach" }).boundingBox())!;
  await expect.poll(async () => (await box()).y + (await box()).height).toBeLessThanOrEqual(attach.y + 4);

  await a.getByRole("button", { name: "Write on the whole screen" }).click();
  await expect.poll(async () => (await box()).height).toBeGreaterThan(a.viewportSize()!.height * 0.6);
  await field.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 3));
  await a.getByRole("button", { name: "Bold" }).click();
  await expect(field).toHaveValue(`**The**${LONG.slice(3)}`);
  await a.getByRole("button", { name: "Undo" }).click();
  await expect(field).toHaveValue(LONG);
  await expect(a.getByRole("button", { name: "Undo" })).toBeDisabled();
  await a.getByRole("button", { name: "Redo" }).click();
  await expect(field).toHaveValue(`**The**${LONG.slice(3)}`);
  await a.getByRole("button", { name: "Smaller text field" }).click();
  await expect.poll(async () => (await box()).height).toBeLessThan(a.viewportSize()!.height * 0.5);
  await a.getByRole("button", { name: "Write on the whole screen" }).click();
  await a.getByRole("button", { name: "Send", exact: true }).click();
  await expect(a.locator(".message", { hasText: "covered hall" })).toBeVisible();
  await expect(field).toHaveValue("");
  await expect.poll(async () => (await box()).height).toBeLessThan(60);

  // The menu grows out of its button and covers it.
  await a.getByRole("button", { name: "Attach" }).click();
  const menu = a.locator(".menu");
  const button = (await a.locator(".attach-btn").boundingBox())!;
  await expect.poll(async () => { const m = (await menu.boundingBox())!; return Math.abs(m.y + m.height - button.y - button.height); }).toBeLessThan(2);
  await a.mouse.click(300, 200);
  await expect(menu).toHaveCount(0);
});

test("sending from higher up ends at the new message", async ({ browser }) => {
  const a = await newPage(browser);
  await signUp(a, uniqueName("nela"));
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: "Skip" }).click();
  await a.getByLabel("Group name").fill("Market");
  await a.getByRole("button", { name: "Create", exact: true }).click();
  const field = a.locator(".composer textarea").last();
  const list = a.locator(".screen .timeline");
  const say = async (t: string) => {
    await field.fill(t);
    await a.getByRole("button", { name: "Send", exact: true }).click();
    await expect(a.locator(".message", { hasText: t.slice(0, 12) }).first()).toBeVisible();
  };
  await expect(field).toBeVisible({ timeout: 15_000 });
  for (let i = 0; i < 7; i++) await say(`${i} is for you. ${LONG}`);
  for (const up of [20, 200, 700]) {
    await list.evaluate((el, y) => el.scrollTo(0, -y), up);
    await a.waitForTimeout(100);
    await say(`From ${up} up. ${LONG}`);
    await a.waitForTimeout(900);
    expect(Math.abs(await list.evaluate((el) => el.scrollTop))).toBeLessThan(2);
  }
});

test("in the iPhone look, nothing hides under the text field or the header", async ({ browser }) => {
  const a = await newPage(browser);
  await a.addInitScript(() => addEventListener("DOMContentLoaded", () => (document.documentElement.dataset.platform = "ios")));
  await signUp(a, uniqueName("nela"));
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: "Skip" }).click();
  await a.getByLabel("Group name").fill("Market");
  await a.getByRole("button", { name: "Create", exact: true }).click();
  const field = a.locator(".composer textarea").last();
  await expect(field).toBeVisible({ timeout: 15_000 });
  for (let i = 0; i < 8; i++) {
    await field.fill(`${i} is for you. ${LONG}`);
    await a.getByRole("button", { name: "Send", exact: true }).click();
    await expect(a.locator(".message", { hasText: `${i} is for you` }).first()).toBeVisible();
  }
  const list = a.locator(".screen .timeline");
  const gap = () => a.evaluate(() => document.querySelector(".composer-row")!.getBoundingClientRect().top - [...document.querySelectorAll(".message-slot")].at(-1)!.getBoundingClientRect().bottom);
  await expect.poll(gap).toBeGreaterThan(2);
  expect(await gap()).toBeLessThan(20);
  await field.fill(LONG);
  await a.waitForTimeout(400);
  expect(await gap()).toBeGreaterThan(2);
  expect(await gap()).toBeLessThan(20);
  await list.evaluate((el) => el.scrollTo(0, -el.scrollHeight));
  await a.waitForTimeout(300);
  const [first, header] = await a.evaluate(() => [".date-chip", ".chat-header"].map((s) => document.querySelector(s)!.getBoundingClientRect()).map((r) => [r.top, r.bottom]));
  expect(first![0]!).toBeGreaterThanOrEqual(header![1]! - 1);
});

test("a field with hardly any room doesn't crash, and is right again once there's room", async ({ browser }) => {
  const a = await newPage(browser);
  await signUp(a, uniqueName("nela"));
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: "Skip" }).click();
  await a.getByLabel("Group name").fill("Market");
  await a.getByRole("button", { name: "Create", exact: true }).click();
  const field = a.locator(".composer textarea").last();
  await expect(field).toBeVisible({ timeout: 15_000 });
  const { width, height } = a.viewportSize()!;
  const usual = (await field.boundingBox())!.height;
  // Opened from a notification, the page may start out narrow. Buttons beside the text then make four lines of a few words,
  // and below it there's one.
  for (const w of [240, 220, 200, 180, 160, 140, 120, 60]) {
    await a.setViewportSize({ width: w, height });
    for (const text of ["Hello there my friend how are you", "Hello there my", "Hi", "", "Hello there my"]) await field.fill(text);
  }
  await field.fill("Hi");
  await a.setViewportSize({ width, height });
  await expect(field).toHaveValue("Hi");
  await expect.poll(async () => Math.abs((await field.boundingBox())!.height - usual)).toBeLessThan(3);
});
