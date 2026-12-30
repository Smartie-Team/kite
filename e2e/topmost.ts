import { expect, type Page } from "@playwright/test";

/** Other screens lie under the one in front or next to it. This leaves only what a finger would reach. */
export const TOPMOST = (el: Element): boolean => {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return false;
  const x = Math.min(innerWidth - 2, Math.max(2, r.left + r.width / 2)), y = r.top + r.height / 2;
  if (r.right <= 0 || r.left >= innerWidth || y < 0 || y > innerHeight) return false;
  const top = document.elementFromPoint(x, y);
  return !!top && el.contains(top);
};
/** Goes back from the screen in front. */
export async function goBack(page: Page): Promise<void> {
  await expect.poll(() => page.locator(".back-btn, button[aria-label=Back], button[aria-label=Назад]").evaluateAll((all, topmost) => {
    const is = new Function(`return ${topmost}`)() as (el: Element) => boolean;
    const front = (all as HTMLElement[]).find(is);
    front?.click();
    return !!front;
  }, TOPMOST.toString())).toBe(true);
  await page.waitForTimeout(500);
}
