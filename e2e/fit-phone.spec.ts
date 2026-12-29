import { expect, test, type Page } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { asIphone } from "./ios";
import { locked, openPasscode } from "./passcodes";

/** What Apple's guidelines can tell by measuring. Empty when a page keeps to them. */
const faults = (page: Page) => page.evaluate(() => {
  const at = (document.querySelector(".auth.lock") ?? [...document.querySelectorAll(".settings-page")].at(-1))!;
  const scroller = at.matches(".auth") ? at : at.querySelector(".scroll")!;
  const end = innerHeight - parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sab"));
  const out: string[] = [];
  // A single pixel lets iOS move the whole page under a finger. The one that explains is for reading, and may be longer.
  const reads = !!at.querySelector(".code-how");
  if (!reads && scroller.scrollHeight > scroller.clientHeight) out.push(`moves by ${scroller.scrollHeight - scroller.clientHeight}`);
  for (const b of at.querySelectorAll("button")) {
    const r = b.getBoundingClientRect();
    if (!r.width || getComputedStyle(b).visibility === "hidden") continue;
    if (Math.min(r.width, r.height) < 43.9) out.push(`${b.textContent || b.ariaLabel} is only ${Math.round(r.width)} by ${Math.round(r.height)}`);
    if (!reads && r.bottom > end) out.push(`${b.textContent || b.ariaLabel} is under the bar at the bottom`);
  }
  const pixel = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
  const light = (layers: string[]) => {
    pixel.clearRect(0, 0, 1, 1);
    for (const c of layers) (pixel.fillStyle = c, pixel.fillRect(0, 0, 1, 1));
    const [r, g, b] = [...pixel.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const t of at.querySelectorAll("h1, h2, h3, p, b, small, button")) {
    if (![...t.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim())) continue;
    const layers: string[] = [];
    for (let e: Element | null = t; e; e = e.parentElement) layers.unshift(getComputedStyle(e).backgroundColor);
    const [a, b] = [light([...layers, getComputedStyle(t).color]), light(layers)].sort((x, y) => y - x) as [number, number];
    if ((a + 0.05) / (b + 0.05) < 4.45) out.push(`hard to read, ${((a + 0.05) / (b + 0.05)).toFixed(2)}: ${t.textContent}`);
    // A long name may end in dots where the whole address is right below it.
    if (t.scrollWidth > t.clientWidth + 1 && !t.closest(".code-account")) out.push(`cut off: ${t.textContent}`);
    if (parseFloat(getComputedStyle(t).fontSize) < 11) out.push(`tiny: ${t.textContent}`);
  }
  return out;
});

for (const [phone, width, height, top, bottom] of [["an iPhone 17", 402, 874, 62, 34], ["the smallest iPhone", 375, 667, 20, 0]] as const) for (const two of [false, true]) {
  test(`the passcode pages fit ${phone}, with ${two ? "two accounts" : "one account"}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const page = await newPage(browser);
    await page.setViewportSize({ width, height });
    await asIphone(page, { face: true });
    if (two) await page.emulateMedia({ colorScheme: "dark" });
    // Playwright's iPhone has neither a notch nor a bar at the bottom.
    await page.addInitScript(([t, b]) => addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: `:root { --sat: ${t}px !important; --sab: ${b}px !important; }` }))), [top, bottom]);
    let keys: number | undefined;
    const fits = async (name: string) => {
      await page.waitForTimeout(600);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/fit-${width}-${name.replace(/\W+/g, "-")}.png` });
      expect.soft(await faults(page), name).toEqual([]);
      // A finger finds the keys where they were on the page before.
      const one = page.locator(".settings-page").last().locator(".keypad").getByRole("button", { name: "1", exact: true });
      if (!(await one.count())) return;
      const y = Math.round((await one.boundingBox())!.y);
      expect.soft(y, `keys on ${name}`).toBe(keys ??= y);
    };
    const enter = async (code: string) => {
      for (const again of [false, true]) {
        await expect(page.getByText(again ? "Enter it again" : "Choose a passcode")).toBeVisible();
        for (const d of code) await page.locator(".keypad").getByRole("button", { name: d, exact: true }).click();
      }
    };
    const signUpTwo = async () => {
      await signUp(page, uniqueName("a-rather-long-name"));
      await page.locator(".tab-bar").getByText("Settings").click();
      await page.locator(".row", { hasText: "Add account" }).click();
      await expect(page.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 15_000 });
      await page.waitForLoadState("networkidle");
      await signUp(page, uniqueName("another-long-name"));
    };
    if (!two) {
      await signUp(page, uniqueName("a-rather-long-name"));
      await openPasscode(page);
      await fits("one: start");
      await page.getByRole("button", { name: "Set a passcode" }).click();
      await enter("111111");
      await expect(page.getByText("Use Face ID too?")).toBeVisible();
      await fits("one: face");
      await page.getByRole("button", { name: "Not now" }).click();
      // Someone with one account hears about it as well, and can set it right there.
      const how = page.locator(".code-how");
      await expect(how).toContainText("A passcode that deletes everything");
      await expect(how).not.toContainText("keeps one account");
      await fits("one: how");
      await how.getByRole("button", { name: "Set one" }).click();
      await expect(page.locator(".code-page")).toContainText("without asking");
      await enter("666666");
      await expect(how).toContainText("You've set one.");
      return;
    }
    await signUpTwo();
    await openPasscode(page);
    await fits("two accounts");
    await page.getByRole("button", { name: "One for each account" }).click();
    await fits("main passcode");
    await enter("111111");
    await expect(page.getByText("Another passcode")).toBeVisible();
    await fits("another passcode");
    await enter("222222");
    await expect(page.getByText("What should Face ID open?")).toBeVisible();
    await fits("face");
    await page.locator(".way").first().click();
    await expect(page.locator(".code-how")).toBeVisible();
    await fits("how");
    await page.getByRole("button", { name: "Done" }).click();
    await page.locator(".row", { hasText: "Delete everything" }).click();
    await fits("delete everything");
    await page.addInitScript(() => ((window as unknown as { phone: { face: boolean } }).phone.face = false));
    await page.reload();
    await locked(page);
    await fits("lock screen");
  });
}

test("back in the settings leads to where someone came from", async ({ browser }) => {
  const page = await newPage(browser);
  await asIphone(page);
  await signUp(page, uniqueName("wanderer"));
  await page.locator(".tab-bar").getByText("Settings").click();
  const title = page.locator(".screen:not([data-leaving]) .page-title");
  const back = () => page.locator(".screen:not([data-leaving])").last().getByRole("button", { name: "Back" }).click();
  // Two ways lead to it. This one is straight from the list.
  const row = page.locator(".tab-page .row", { hasText: "Encryption" });
  await row.click();
  await expect(title).toHaveText(["Encryption"]);
  // Not the bright mark of a list that stays beside its page.
  expect(await row.evaluate((el) => getComputedStyle(el).color === getComputedStyle(document.body).color)).toBe(true);
  await back();
  await expect(page.locator(".screen")).toHaveCount(0);
  // The other one goes through Privacy.
  await page.locator(".tab-page .row", { hasText: "Privacy and security" }).click();
  await page.locator(".screen .row", { hasText: "Encryption" }).click();
  await expect(title.last()).toHaveText("Encryption");
  await back();
  await expect(title).toHaveText(["Privacy and security"]);
  await back();
  await expect(page.locator(".screen")).toHaveCount(0);
});
