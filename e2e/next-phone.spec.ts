import { expect, test, type Page } from "@playwright/test";
import { message, newPage, signUp, startChat, uniqueName } from "./helpers";

/** Pulls up on the messages with one finger, and lets go unless told to hold on. */
const pull = (page: Page, up: number, letGo = true) => page.locator(".screen:not([data-leaving]) .timeline").last().evaluate(async (el, { up, letGo }) => {
  const fire = (type: string, y: number) => {
    const t = { identifier: 1, target: el, clientX: 200, clientY: y };
    el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [t], changedTouches: [t] }));
  };
  fire("touchstart", 600);
  for (let i = 1; i <= 12; i++) {
    await new Promise((r) => setTimeout(r, 16));
    fire("touchmove", 600 - (up * i) / 12);
  }
  if (letGo) fire("touchend", 600 - up);
}, { up, letGo });
/** iOS bounces only what can scroll, and a list that fits can't. */
const bounces = (page: Page, list: string) => page.locator(list).last().evaluate((el) => {
  const before = el.scrollTop;
  el.scrollTop = before + (getComputedStyle(el).flexDirection === "column-reverse" ? -50 : 50);
  const moved = Math.abs(el.scrollTop - before);
  el.scrollTop = before;
  return moved;
});
/** How far the hint is below the last thing in the chat, and above the text field. Less than nothing would cover it. */
const gaps = (page: Page) => page.locator(".screen:not([data-leaving])").last().evaluate((screen) => {
  const box = (s: string) => [...screen.querySelectorAll(s)].at(-1)!.getBoundingClientRect();
  const hint = box(".next-unread");
  return [hint.top - box(".timeline-inner > :last-child").bottom, box(".composer").top - hint.bottom];
});
const title = (page: Page) => page.locator(".screen:not([data-leaving]) .chat-peer").last();

test("pulling up past the newest message opens the next unread chat, until there's none left", async ({ browser }) => {
  test.setTimeout(150_000);
  const [me, ann, bob] = [await newPage(browser), await newPage(browser), await newPage(browser)];
  const names = [uniqueName("me"), uniqueName("ann"), uniqueName("bob")] as const;
  await Promise.all([signUp(me, names[0]), signUp(ann, names[1]), signUp(bob, names[2])]);
  await startChat(ann, me, names[0]);
  await me.locator(".back-btn").last().click();
  await expect(me.locator(".screen")).toHaveCount(0);
  await startChat(bob, me, names[0]);
  await ann.locator(".composer textarea").last().fill("Are you coming tonight?");
  await ann.locator(".send-btn").last().click();
  await expect(me.locator(".back-btn .badge")).toHaveText("1", { timeout: 20_000 });

  await expect(title(me)).toContainText(names[2]);
  // Hardly anything in it, and still it gives under a finger. That takes a single pixel to scroll.
  expect(await bounces(me, ".timeline")).toBe(1);
  // Nobody ends up in another chat by playing with this one.
  await pull(me, 220);
  await expect(title(me)).toContainText(names[2]);

  await me.locator(".back-btn").last().click();
  await expect(me.locator(".screen")).toHaveCount(0);
  expect(await bounces(me, ".chat-list")).toBe(1);
  await me.locator(".tab-bar").getByText("Settings").click();
  await me.locator(".row", { hasText: "Appearance" }).click();
  await me.getByRole("switch", { name: "Pull up for the next chat" }).click();
  await me.locator(".screen .back-btn, .screen [aria-label='Back']").last().click();
  await me.locator(".tab-bar").getByText("Chats").click();
  await me.locator(".chat-row", { hasText: names[2] }).click();

  // A short pull does nothing.
  await expect(title(me)).toContainText(names[2]);
  await pull(me, 90);
  await expect(me.locator(".next-unread")).toHaveCount(0);
  await expect(title(me)).toContainText(names[2]);
  // Further, it says where it goes. Going back with the finger still down would call it off.
  await pull(me, 220, false);
  await expect(me.locator(".next-unread")).toContainText(names[1]);
  await expect(me.locator(".next-unread")).toContainText("Let go to open");
  expect(Math.min(...(await gaps(me)))).toBeGreaterThan(0);
  if (process.env.SHOTS) await me.waitForTimeout(300), await me.screenshot({ path: `${process.env.SHOTS}/next.png` });
  await pull(me, 220);
  await expect(title(me)).toContainText(names[1]);
  await expect(message(me, "Are you coming tonight?")).toBeVisible();
  await expect(me.locator(".screen")).toHaveCount(1, { timeout: 5000 });
  await expect(me.locator(".next-unread")).toHaveCount(0);

  // That was the last one.
  await expect(me.locator(".back-btn .badge")).toHaveCount(0);
  await pull(me, 220, false);
  await expect(me.locator(".next-unread")).toContainText("You've read everything");
  expect(Math.min(...(await gaps(me)))).toBeGreaterThan(0);
  if (process.env.SHOTS) await me.waitForTimeout(300), await me.screenshot({ path: `${process.env.SHOTS}/next-none.png` });
  await pull(me, 220);
  await expect(title(me)).toContainText(names[1]);
  // Back leads to the list, not to the chat before.
  await me.locator(".back-btn").last().click();
  await expect(me.locator(".screen")).toHaveCount(0);
});
