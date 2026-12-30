import { expect, test, type Page } from "@playwright/test";
import { hold, message, newPage, signUp, startChat, uniqueName } from "./helpers";

const send = async (p: Page, text: string) => {
  await p.locator(".composer textarea").last().fill(text);
  await p.getByRole("button", { name: "Send", exact: true }).last().click();
};
/** Where the newest screen is in every frame after `run`, and whether anything around the screens was scrolled. */
const watch = (p: Page, selector: string) => p.evaluate(async (selector) => {
  const before = document.querySelectorAll(".screen").length;
  const seen: { x: number; aside: number }[] = [];
  [...document.querySelectorAll<HTMLElement>(selector)].at(-1)!.click();
  const start = performance.now();
  while (performance.now() - start < 900) {
    await new Promise((r) => requestAnimationFrame(r));
    const screens = document.querySelectorAll(".screen");
    if (screens.length > before) seen.push({ x: Math.round([...screens].at(-1)!.getBoundingClientRect().x), aside: document.querySelector(".mobile")!.scrollLeft });
  }
  return seen;
}, selector);
/** It comes in from the right, and nothing else moves the screens. */
const comesFromTheRight = (seen: { x: number; aside: number }[]) => {
  expect(seen.length).toBeGreaterThan(5);
  expect(Math.max(...seen.map((s) => s.aside))).toBe(0);
  expect(seen[0]!.x).toBeGreaterThan(100);
  const back = seen.findIndex((s, i) => s.x < 0 || (i && s.x > seen[i - 1]!.x));
  expect(back < 0 ? [] : seen.map((s) => s.x).slice(Math.max(0, back - 3), back + 4), "where it went back, or too far").toEqual([]);
  expect(seen.at(-1)!.x).toBe(0);
};

test("chats and threads with something unread slide in from the right", async ({ browser }) => {
  const [aName, bName] = [uniqueName("tove"), uniqueName("ulf")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  a.setDefaultTimeout(20_000);
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await send(a, "Who brings the tent?");
  await expect(message(b, "Who brings the tent?")).toBeVisible({ timeout: 15_000 });
  await hold(message(b, "Who brings the tent?").locator(".bubble"), 600);
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  for (let i = 0; i < 12; i++) await send(b, `I can, part ${i}.\nIt has two lines.`);
  await expect(a.locator(".to-thread .badge")).toHaveText("12", { timeout: 20_000 });
  comesFromTheRight(await watch(a, ".to-thread"));
  await expect(a.locator(".unread-divider").last()).toBeInViewport();

  // The same for a chat that opens at its first unread message.
  await a.goBack();
  await a.goBack();
  await expect(a.locator(".screen")).toHaveCount(0);
  await b.goBack();
  await expect(b.locator("[data-leaving]")).toHaveCount(0);
  for (let i = 0; i < 12; i++) await send(b, `And the stove, part ${i}.\nIt has two lines.`);
  await expect(a.locator(".chat-row:visible .badge:not(.thread-badge)")).toHaveText("12", { timeout: 20_000 });
  comesFromTheRight(await watch(a, ".chat-row"));
  await expect(a.locator(".unread-divider").last()).toBeInViewport();
});
