import { expect, test, type Browser, type BrowserContext, type BrowserContextOptions, type Locator, type Page } from "@playwright/test";

export const PASSWORD = "kite-dev-password";
export const uniqueName = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

async function fillForm(page: Page, name: string, register: boolean) {
  await page.goto("/");
  await page.getByRole("button", { name: register ? "Create an account" : "Sign in" }).click();
  await page.getByLabel("Homeserver").fill("localhost");
  await page.getByLabel(/^Username/).fill(name);
  await page.locator("input[name=password]").fill(PASSWORD);
  if (register) await page.getByLabel("Repeat password").fill(PASSWORD);
  await page.locator("form button[type=submit]").click();
}
/** Creates an account through the app and returns its recovery key. */
export async function signUp(page: Page, name: string): Promise<string> {
  await fillForm(page, name, true);
  const key = await page.locator(".recovery-key").innerText({ timeout: 30_000 });
  await page.getByText("I've saved it").click();
  await page.getByRole("button", { name: "Done" }).click();
  return key;
}
export const signIn = (page: Page, name: string) => fillForm(page, name, false);
let open: { testId: string; contexts: BrowserContext[] } = { testId: "", contexts: [] };
export async function newPage(browser: Browser, options: BrowserContextOptions = {}): Promise<Page> {
  // Pages left over from the last test keep syncing and drawing, and slow this one down.
  const { testId } = test.info();
  if (open.testId !== testId) {
    await Promise.all(open.contexts.map((c) => c.close().catch(() => undefined)));
    open = { testId, contexts: [] };
  }
  const context = await browser.newContext(options);
  open.contexts.push(context);
  const page = await context.newPage();
  // Whoever runs the tests shouldn't hear them. Chromium has a flag for this, WebKit doesn't.
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect as (...args: unknown[]) => AudioNode;
    AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode, ...rest: unknown[]) {
      return to instanceof AudioDestinationNode ? to : connect.call(this, to, ...rest);
    } as typeof AudioNode.prototype.connect;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      this.muted = true;
      return play.call(this);
    };
    // What starts by itself never calls play().
    for (const type of ["loadstart", "loadedmetadata", "play"]) document.addEventListener(type, (e) => e.target instanceof HTMLMediaElement && (e.target.muted = true), true);
  });
  page.on("pageerror", (e) => { throw e; });
  return page;
}
export async function send(page: Page, text: string) {
  const box = page.locator(".composer textarea").last();
  await box.fill(text);
  await box.press("Enter");
}
export const message = (page: Page, text: string) => page.locator(".message", { hasText: text }).last();
/** The whole menu of a message. While it's still being sent, the menu only offers to copy the text. */
export async function openMenuOf(page: Page, text: string) {
  await expect(message(page, text)).toBeVisible({ timeout: 15_000 });
  await expect(message(page, text).locator(".checks.sending")).toHaveCount(0, { timeout: 15_000 });
  await message(page, text).locator(".bubble").click({ button: "right" });
}
export async function startChat(from: Page, to: Page, toName: string) {
  await from.getByRole("button", { name: /New message/ }).first().click();
  await from.locator(".dialog input").first().fill(`@${toName}:localhost`);
  await from.locator(".dialog .row", { hasText: toName }).first().click();
  await expect(from.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await expect(to.locator(".chat-row").first()).toContainText("Wants to chat with you", { timeout: 20_000 });
  await to.locator(".chat-row").first().click();
  await to.getByRole("button", { name: "Start chatting" }).click();
  await expect(to.locator(".composer")).toBeVisible({ timeout: 15_000 });
}

/** Drags one finger over an element, starting at x in page pixels. With `hold`, the finger stays down until `lift`. */
export async function drag(target: Locator, from: number, to: number, { dy = 0, hold = false } = {}): Promise<void> {
  await target.evaluate(async (el, { from, to, dy, hold }) => {
    const box = el.getBoundingClientRect();
    const y0 = Math.max(80, box.top + Math.min(box.height / 2, 200));
    const fire = (type: string, x: number, y: number) => {
      // WebKit on a Mac has no Touch constructor, so a plain event carries the finger.
      const t = { identifier: 1, target: el, clientX: x, clientY: y };
      el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [t], changedTouches: [t] }));
    };
    fire("touchstart", from, y0);
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
      await new Promise((r) => setTimeout(r, 16));
      fire("touchmove", from + ((to - from) * i) / steps, y0 + (dy * i) / steps);
    }
    if (!hold) fire("touchend", to, y0 + dy);
  }, { from, to, dy, hold });
}
export const lift = (target: Locator) => target.evaluate((el) => void el.dispatchEvent(Object.assign(new Event("touchend", { bubbles: true, cancelable: true }), { touches: [] })));

/** Holds a finger on something, moves it left or up, and lets go. */
export async function hold(target: Locator, ms: number, { left = 0, up = 0 } = {}): Promise<void> {
  await target.evaluate(async (el, { ms, left, up }) => {
    const box = el.getBoundingClientRect();
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
    const wait = (t: number) => new Promise((r) => setTimeout(r, t));
    const fire = (type: string, dx: number, dy: number) => {
      const t = { identifier: 1, target: el, clientX: x - dx, clientY: y - dy };
      el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [t], changedTouches: [t] }));
    };
    fire("touchstart", 0, 0);
    await wait(ms);
    for (let i = 1; i <= 10 && (left || up); i++) {
      fire("touchmove", (left * i) / 10, (up * i) / 10);
      await wait(16);
    }
    fire("touchend", left, up);
  }, { ms, left, up });
}
