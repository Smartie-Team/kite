import { devices, expect, test } from "@playwright/test";
import { drag, hold, message, newPage, signUp, startChat, uniqueName } from "./helpers";

test("code wraps, copies with a tap and can be swiped, and the send button takes a slow finger", async ({ browser }) => {
  const [aName, bName] = [uniqueName("ivy"), uniqueName("otto")];
  const [a, b] = [await newPage(browser, devices["iPhone 15"]), await newPage(browser, devices["iPhone 15"])];
  await a.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => (document.documentElement.dataset.platform = "ios"));
    Object.assign(navigator.clipboard, { writeText: async (t: string) => void Object.assign(window, { copied: t }) });
  });
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  const box = a.locator(".composer textarea").last();
  const button = a.getByRole("button", { name: "Send", exact: true }).last();

  // The finger slides off the button a little, which iOS no longer counts as a click.
  const plain = "Kite doesn't let room creators in when their level isn't listed anywhere in the room\nsecond line";
  await box.fill("```\n" + plain + "\n```");
  await hold(button, 250, { up: 30 });
  const text = message(a, "second line");
  await expect(text).toBeVisible();
  await expect(text.locator("[class^=hljs-]")).toHaveCount(0);
  await expect(box).toHaveValue("");
  const pre = text.locator("pre");
  expect(await pre.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);

  await box.fill("```js\nconst answer = 42;\n```");
  await button.tap();
  await expect(message(a, "const answer").locator(".hljs-keyword")).toHaveText("const");

  // Changing a message has no menu to open, so a finger that stays long still saves it.
  await hold(message(a, "const answer").locator(".meta"), 600);
  await a.getByRole("menuitem", { name: "Edit" }).tap();
  await box.fill("```js\nconst answer = 43;\n```");
  await hold(a.getByRole("button", { name: "Save", exact: true }), 600);
  await expect(message(a, "answer = 43")).toBeVisible();

  await text.getByRole("button", { name: "Copy code" }).tap();
  await expect.poll(() => a.evaluate(() => (window as unknown as { copied?: string }).copied)).toBe(plain);
  await expect(a.locator(".menu")).toHaveCount(0);

  await drag(pre, 300, 120);
  await expect(a.locator(".composer-context")).toContainText("Reply to");

  // The same goes for a photo, and it goes out once.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await a.locator("input[type=file]").first().setInputFiles({ name: "dot.png", mimeType: "image/png", buffer: png });
  await a.getByLabel("Caption").fill("One dot");
  await a.waitForTimeout(500);
  await hold(a.locator(".caption-bar .send-btn"), 250, { up: 30 });
  await expect(a.locator(".message", { hasText: "One dot" })).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(1500);
  await expect(a.locator(".message", { hasText: "One dot" })).toHaveCount(1);
});
