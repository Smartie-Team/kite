import { expect, test, type Page } from "@playwright/test";
import { message, newPage, signUp, uniqueName } from "./helpers";
import { asIphone } from "./ios";
import { goBack, TOPMOST } from "./topmost";

/** What someone sets in the iPhone's own settings. Body text is 17 to begin with, 23 at the largest ordinary size, and up to 53. */
const setSystemSize = (page: Page, px: number) => page.addStyleTag({ content: `.text-probe { font-size: ${px}px !important; }` });
const sizeOf = (page: Page, css: string) => page.locator(css).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));

test("text is as large as the iPhone's settings say, and nothing falls off the screen", async ({ browser }) => {
  const a = await newPage(browser);
  await asIphone(a);
  await signUp(a, uniqueName("vera"));
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: "Skip" }).click();
  await a.getByLabel("Group name").fill("The harbour at the end of the long road");
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await expect(a.locator(".composer:visible")).toBeVisible({ timeout: 15_000 });
  await a.locator(".composer textarea").last().fill("The ferry leaves at nine from the far end of the pier");
  await a.getByRole("button", { name: "Send", exact: true }).click();
  await expect(message(a, "The ferry")).toBeVisible();
  const text = ".message .bubble";
  const normal = await sizeOf(a, text);
  expect(normal).toBe(16);

  /** Text that sticks out of its own row, and anything wider than the screen. */
  const cutOff = () => a.evaluate((topmost) => {
    const isTopmost = new Function(`return ${topmost}`)() as (el: Element) => boolean;
    const wrong: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(".row, .chat-row, .btn, .chat-header, .list-header, .page-header, .segmented button, .tab-bar button, .folder-tabs button")) {
      const box = el.getBoundingClientRect();
      if (!isTopmost(el)) continue;
      const name = `${el.className} "${el.textContent!.trim().slice(0, 30)}"`;
      if (box.right > innerWidth + 1 || box.left < -1) wrong.push(`${name} is wider than the screen`);
      for (const inner of el.querySelectorAll<HTMLElement>("b, span, small, h1")) {
        const r = inner.getBoundingClientRect();
        if (r.height && inner.textContent!.trim() && (r.bottom > box.bottom + 2 || r.top < box.top - 2)) wrong.push(`${name} has text outside: ${inner.textContent!.trim().slice(0, 20)}`);
      }
    }
    if (document.documentElement.scrollWidth > innerWidth) wrong.push("the page scrolls sideways");
    return wrong;
  }, TOPMOST.toString());

  for (const [px, wanted] of [[23, 22], [53, 34]] as const) {
    // The chat may still be sliding in.
    await a.waitForTimeout(700);
    await setSystemSize(a, px);
    await expect.poll(() => sizeOf(a, text)).toBe(wanted);
    expect.soft(await cutOff(), `chat at ${px}`).toEqual([]);
    if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/text-${px}-chat.png` });
    await goBack(a);
    await expect(a.locator(".chat-row:visible").first()).toBeVisible();
    await a.waitForTimeout(600);
    expect.soft(await cutOff(), `list at ${px}`).toEqual([]);
    if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/text-${px}-list.png` });
    await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Settings/ }).click();
    await a.waitForTimeout(400);
    expect.soft(await cutOff(), `settings at ${px}`).toEqual([]);
    if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/text-${px}-settings.png` });
    await a.locator(".row", { hasText: "Appearance" }).click();
    await a.waitForTimeout(600);
    expect.soft(await cutOff(), `appearance at ${px}`).toEqual([]);
    if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/text-${px}-appearance.png` });
    await goBack(a);
    await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Chats/ }).click();
    await a.locator(".chat-row:visible").first().click();
    await expect(message(a, "The ferry")).toBeVisible();
  }

  // Someone who'd rather choose for Kite alone still can.
  await goBack(a);
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Settings/ }).click();
  await a.locator(".row", { hasText: "Appearance" }).click();
  await expect(a.getByRole("slider", { name: "Text size" })).toHaveCount(0);
  await a.locator(".row", { hasText: "Text size from iPhone settings" }).getByRole("switch").click();
  await expect(a.getByRole("slider", { name: "Text size" })).toHaveValue("16");
  expect(await a.evaluate(() => document.documentElement.style.getPropertyValue("--text-size"))).toBe("16px");
});
