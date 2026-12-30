import { expect, test, type Locator } from "@playwright/test";
import { message, newPage, openMenuOf, send, signUp, startChat, uniqueName } from "./helpers";

/**
 * Japanese, Chinese and Korean are typed in two steps. Enter first picks a word, and Escape first takes its letters back.
 * Chromium says so with isComposing. Safari says it a moment too late, and only the key code 229 tells.
 */
const key = (at: Locator, name: string, how: "composing" | "229") => at.evaluate((el, { name, how }) => {
  const e = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, isComposing: how === "composing" });
  if (how === "229") Object.defineProperty(e, "keyCode", { value: 229 });
  el.dispatchEvent(e);
}, { name, how });

test("choosing a word while typing Japanese neither sends the message nor closes anything", async ({ browser }) => {
  const [a, b] = [await newPage(browser), await newPage(browser)];
  const [ai, ben] = [uniqueName("ai"), uniqueName("ben")];
  await Promise.all([signUp(a, ai), signUp(b, ben)]);
  await startChat(a, b, ben);
  await send(a, "Hello");
  await expect(message(b, "Hello")).toBeVisible({ timeout: 15_000 });
  const box = a.locator(".composer textarea").last();
  for (const how of ["composing", "229"] as const) {
    await box.fill("こんにちは");
    await key(box, "Enter", how);
    await key(box, "Escape", how);
    await key(box, "ArrowUp", how);
    await expect(box).toHaveValue("こんにちは");
    await expect(a.locator(".chat-header")).toBeVisible();
    await expect(a.locator(".message", { hasText: "こんにちは" })).toHaveCount(0);
  }
  // The next Enter is meant for Kite.
  await box.press("Enter");
  await expect(message(b, "こんにちは")).toBeVisible({ timeout: 15_000 });
  await expect(box).toHaveValue("");

  // Editing: Escape with letters in the air keeps the edit, a plain one ends it.
  await openMenuOf(a, "Hello");
  await a.getByRole("menuitem", { name: "Edit" }).click();
  await expect(box).toHaveValue("Hello");
  await box.fill("もしもし");
  await key(box, "Escape", "229");
  await expect(box).toHaveValue("もしもし");
  await key(box, "Enter", "229");
  await expect(message(b, "Hello")).toBeVisible();
  await box.press("Enter");
  await expect(message(b, "もしもし")).toBeVisible({ timeout: 15_000 });

  // A dialog with a text field.
  await a.getByRole("button", { name: /New message/ }).first().click();
  const search = a.locator(".dialog input").first();
  await search.fill("にほん");
  await key(search, "Escape", "229");
  await key(search, "Enter", "composing");
  await expect(search).toHaveValue("にほん");
  await search.press("Escape");
  await expect(a.locator(".dialog")).toHaveCount(0);
});
