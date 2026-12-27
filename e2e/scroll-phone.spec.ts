/*
 * What a chat does with its scroll position, in the cases that Telegram for iOS tests too:
 * CoreListChatHistoryArrivalTests, ChatHistoryEndScrollTests and KeyboardInsetAttachmentTests.
 */
import { expect, test, type Page } from "@playwright/test";
import { newPage, signUp, startChat, uniqueName } from "./helpers";

const TALL = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of a long story.`).join("\n");
const KEYBOARD = 336;

const iphone = (p: Page) => p.addInitScript(() => addEventListener("DOMContentLoaded", () => {
  document.documentElement.dataset.platform = "ios";
  document.head.append(Object.assign(document.createElement("style"), { textContent: ":root{--sat:59px!important;--sab:34px!important}" }));
}));
const field = (p: Page) => p.locator(".screen .composer textarea").last();
async function say(p: Page, text: string) {
  await field(p).fill(text);
  await p.getByRole("button", { name: "Send", exact: true }).last().click();
}
const seen = (p: Page, text: string) => expect(p.locator(".message", { hasText: text }).last()).toBeVisible({ timeout: 15_000 });
const keyboard = (p: Page, height: number) => p.evaluate((h) => window.dispatchEvent(Object.assign(new Event(h ? "keyboardWillShow" : "keyboardWillHide"), { keyboardHeight: h })), height);
/** From the end of the last message to the text field. */
const gap = (p: Page) => p.evaluate(() => {
  const chat = [...document.querySelectorAll(".screen .chat")].at(-1)!;
  return Math.round(chat.querySelector(".composer-row")!.getBoundingClientRect().top - [...chat.querySelectorAll(".message-slot")].at(-1)!.getBoundingClientRect().bottom);
});
const atEnd = async (p: Page) => {
  await expect.poll(() => gap(p), { timeout: 5_000 }).toBeGreaterThanOrEqual(4);
  expect(await gap(p)).toBeLessThanOrEqual(16);
};
const list = (p: Page) => p.locator(".screen .timeline").last();
const scrollUp = async (p: Page, by: number) => {
  await list(p).evaluate((el, y) => el.scrollTo(0, -y), by);
  await p.waitForTimeout(300);
};
/** Where the top of a message is, from the top of the space for messages. */
const topOf = (p: Page, text: string) => p.locator(".message-slot", { hasText: text }).last().evaluate((el) => {
  const s = el.closest<HTMLElement>(".timeline")!;
  return Math.round(el.getBoundingClientRect().top - s.getBoundingClientRect().top - parseFloat(s.style.paddingTop));
});

let a: Page, b: Page;
test.beforeEach(async ({ browser }) => {
  a = await newPage(browser);
  b = await newPage(browser);
  await iphone(b);
  const name = uniqueName("mia");
  await signUp(a, uniqueName("jana"));
  await signUp(b, name);
  await startChat(a, b, name);
  for (let i = 0; i < 12; i++) await say(a, `Earlier message ${i}.\nIt has two lines.`);
  await seen(b, "Earlier message 11");
  await b.waitForTimeout(500);
});

test("a long message arrives and gets an answer", async () => {
  await atEnd(b);
  await say(a, TALL);
  await seen(b, "Line 60");
  await b.waitForTimeout(500);
  await atEnd(b); // Still at the end, so the last lines show.
  await say(b, "Read it all");
  await seen(b, "Read it all");
  await b.waitForTimeout(500);
  await atEnd(b);
  // The end of the long message is right above the answer.
  const above = await b.evaluate(() => {
    const [long, mine] = [...document.querySelectorAll(".screen .message-slot")].slice(-2).map((e) => e.getBoundingClientRect());
    return mine!.top - long!.bottom;
  });
  expect(above).toBeLessThan(30);
});

test("someone reading further up isn't moved, and the button goes to the start of a tall message first", async () => {
  await scrollUp(b, 400);
  const before = await topOf(b, "Earlier message 5");
  await say(a, TALL);
  await expect(b.locator(".to-bottom .badge")).toBeVisible({ timeout: 15_000 });
  await b.waitForTimeout(400);
  expect(Math.abs(await topOf(b, "Earlier message 5") - before)).toBeLessThanOrEqual(1);
  const down = b.getByRole("button", { name: /newest messages/ });
  await down.click();
  await b.waitForTimeout(900);
  const top = await topOf(b, "Line 60");
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top).toBeLessThan(60);
  await down.click();
  await b.waitForTimeout(1000);
  await atEnd(b);
});

test("answering from further up goes to the answer", async () => {
  await say(a, TALL);
  await seen(b, "Line 60");
  await scrollUp(b, 600);
  await say(b, "Here is my answer");
  await b.waitForTimeout(1200);
  await atEnd(b);
});

test("the keyboard takes the chat with it both ways, and nothing jumps", async () => {
  await field(b).focus();
  // The place of everything on every frame, with the date that sticks to the top.
  const watch = async (height: number) => {
    await b.evaluate(() => {
      const w = window as unknown as { seen: number[][] };
      w.seen = [];
      const chat = document.querySelector(".screen .chat")!;
      const y = (s: string) => [...chat.querySelectorAll(s)].at(-1)!.getBoundingClientRect().top;
      const start = performance.now();
      const step = () => {
        w.seen.push([y(".composer-row"), y(".message-slot"), y(".date-chip")]);
        if (performance.now() - start < 700) requestAnimationFrame(step);
      };
      step();
    });
    await keyboard(b, height);
    await b.waitForTimeout(900);
    return b.evaluate(() => (window as unknown as { seen: number[][] }).seen);
  };
  for (const height of [KEYBOARD, 0]) {
    const frames = await watch(height);
    const [first, last] = [frames[0]!, frames.at(-1)!];
    const travel = Math.abs(last[0]! - first[0]!);
    expect(travel).toBeGreaterThan(250);
    // WebKit works out where a moving thing is each time it's asked, so two answers can be a few pixels apart.
    const near = 6;
    // The last message stays with the text field all the way.
    for (const f of frames) expect(Math.abs(f[0]! - f[1]! - (first[0]! - first[1]!))).toBeLessThanOrEqual(near);
    // The date stays where it is.
    for (const f of frames) expect(Math.abs(f[2]! - first[2]!)).toBeLessThanOrEqual(near);
    // Always the same way, never back.
    for (let i = 1; i < frames.length; i++) expect((frames[i]![0]! - frames[i - 1]![0]!) * (height ? -1 : 1)).toBeGreaterThanOrEqual(-1);
    await atEnd(b);
  }
});

test("sending with the keyboard open, then closing it, leaves no hole", async () => {
  await field(b).focus();
  await keyboard(b, KEYBOARD);
  await b.waitForTimeout(400);
  await atEnd(b);
  await say(b, "Two lines at least, so that the text field grows while the keyboard is open and shrinks after sending.");
  await b.waitForTimeout(600);
  await atEnd(b);
  await keyboard(b, 0);
  await b.waitForTimeout(500);
  await atEnd(b);
  // The same while the message is still on its way.
  await keyboard(b, KEYBOARD);
  await say(b, "Quick one");
  await keyboard(b, 0);
  await b.waitForTimeout(900);
  await atEnd(b);
});

test("a chat opens at the first unread message", async () => {
  await b.locator(".back-btn").last().click();
  for (let i = 0; i < 14; i++) await say(a, `Unread ${i}.\nIt has two lines.`);
  await expect(b.locator(".chat-row:visible .badge")).toHaveText("14", { timeout: 15_000 });
  await b.locator(".chat-row").first().click();
  await expect(b.locator(".unread-divider")).toBeVisible();
  await b.waitForTimeout(700);
  expect(await topOf(b, "Unread 0")).toBeLessThan(90);
  expect(await topOf(b, "Unread 0")).toBeGreaterThan(0);
  // What's further down keeps its mark until it has been on the screen.
  const marked = b.locator(".screen .message-slot[data-unread]");
  await expect(marked.last()).toContainText("Unread 13");
  await b.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/unread-marks.png` });
  await expect(b.locator(".message-slot", { hasText: "Unread 0" })).not.toHaveAttribute("data-unread", "true");
  await expect(b.locator(".message-slot", { hasText: "Earlier message 11" })).not.toHaveAttribute("data-unread", "true");
  // A hand on the list, or it stays at the line for a moment, whatever comes in.
  await list(b).evaluate((el) => (el.dispatchEvent(new Event("pointerdown")), el.scrollTo(0, 0)));
  await expect(marked).toHaveCount(0, { timeout: 5_000 });

  // The chat stays open while its owner is elsewhere.
  await b.evaluate(() => (document.hasFocus = () => false));
  await say(a, "While you were out");
  await seen(b, "While you were out");
  await expect(marked).toHaveCount(1);
  await expect(b.locator(".unread-divider + .group")).toContainText("While you were out");
  await b.waitForTimeout(1200);
  await expect(marked).toHaveCount(1);
  await b.evaluate(() => (delete (document as { hasFocus?: unknown }).hasFocus, window.dispatchEvent(new Event("focus"))));
  await expect(marked).toHaveCount(0, { timeout: 5_000 });
});

test("after a long time away a chat opens where reading stopped, not at its end", async () => {
  await b.locator(".back-btn").last().click();
  await b.waitForTimeout(500);
  await b.context().setOffline(true);
  // More than one answer of the server holds, so the last message that was read isn't next to the new ones.
  for (let i = 0; i < 70; i++) await say(a, `Missed ${i}.\nIt has two lines.`);
  await seen(a, "Missed 69");
  await expect(a.locator('.message [aria-label="Sending"]')).toHaveCount(0, { timeout: 30_000 });
  await b.context().setOffline(false);
  await expect(b.locator(".chat-row").first()).toContainText("Missed 69", { timeout: 40_000 });
  await b.locator(".chat-row").first().click();
  await expect(b.locator(".unread-divider")).toBeVisible({ timeout: 10_000 });
  await b.waitForTimeout(900);
  expect(await topOf(b, "Missed 0.")).toBeLessThan(90);
  expect(await topOf(b, "Missed 0.")).toBeGreaterThan(0);
  // Nothing further down counts as read, and scrolling gets there without a hole.
  const all = new Set<string>();
  for (let i = 0; i < 60 && !all.has("Missed 69."); i++) {
    for (const t of await b.locator(".screen .message").allInnerTexts()) for (const m of t.match(/Missed \d+\./g) ?? []) all.add(m);
    await list(b).evaluate((el) => el.scrollBy(0, 500));
    await b.waitForTimeout(150);
  }
  expect(all.size).toBe(70);
});

test("a chat that was open while the network was gone goes on from the last message that was there", async () => {
  await b.context().setOffline(true);
  for (let i = 0; i < 70; i++) await say(a, `Missed ${i}.\nIt has two lines.`);
  await seen(a, "Missed 69");
  await expect(a.locator('.message [aria-label="Sending"]')).toHaveCount(0, { timeout: 30_000 });
  await b.context().setOffline(false);
  await expect(b.locator(".unread-divider")).toBeVisible({ timeout: 40_000 });
  await b.waitForTimeout(900);
  expect(await topOf(b, "Missed 0.")).toBeLessThan(90);
  expect(await topOf(b, "Missed 0.")).toBeGreaterThan(0);
});

test("a finger takes the keyboard down, and letting go moves nothing twice", async () => {
  await field(b).focus();
  await keyboard(b, KEYBOARD);
  await b.waitForTimeout(400);
  const y = () => b.evaluate(() => [".composer-row", ".message-slot"].map((s) => [...document.querySelectorAll(`.screen ${s}`)].at(-1)!.getBoundingClientRect().top));
  const start = await y();
  // The list follows the finger by scrolling, the text field by being told.
  for (const by of [40, 120, 200, 280]) {
    await list(b).evaluate((el, d) => el.scrollTo(0, -d), by);
    await b.evaluate((d) => window.dispatchEvent(Object.assign(new Event("keyboardPull"), { by: d })), by);
    const [foot, message] = await y();
    expect(Math.abs(foot! - start[0]! - by)).toBeLessThanOrEqual(1);
    expect(Math.abs(message! - start[1]! - by)).toBeLessThanOrEqual(1);
  }
  const held = await y();
  await keyboard(b, 0);
  for (let i = 0; i < 12; i++) {
    const [foot, message] = await y();
    // Only the last stretch is left to go, and the message goes with the field.
    expect(foot!).toBeGreaterThanOrEqual(held[0]! - 1);
    expect(foot!).toBeLessThanOrEqual(held[0]! + KEYBOARD - 280);
    expect(Math.abs(foot! - message! - (held[0]! - held[1]!))).toBeLessThanOrEqual(6);
    await b.waitForTimeout(30);
  }
  await b.waitForTimeout(300);
  await atEnd(b);
});

test("letting go halfway brings the keyboard and the field back", async () => {
  await field(b).focus();
  await keyboard(b, KEYBOARD);
  await b.waitForTimeout(400);
  await b.evaluate(() => window.dispatchEvent(Object.assign(new Event("keyboardPull"), { by: 90 })));
  await keyboard(b, KEYBOARD);
  await b.waitForTimeout(500);
  await atEnd(b);
  await keyboard(b, 0);
  await b.waitForTimeout(500);
  await atEnd(b);
});
