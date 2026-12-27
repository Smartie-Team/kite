import { expect, test, type Page } from "@playwright/test";
import { message, newPage, openMenuOf, send, signIn, signUp, uniqueName } from "./helpers";

test("a draft goes on on another device, and the server can't read it", async ({ browser }) => {
  test.setTimeout(150_000);
  const name = uniqueName("dora");
  const [a, b, c] = [await newPage(browser), await newPage(browser), await newPage(browser)];
  const seen: string[] = [];
  for (const p of [a, b]) p.on("request", (r) => void (/sendToDevice|account_data/.test(r.url()) && seen.push(`${r.url()} ${r.postData() ?? ""}`)));
  const key = await signUp(a, name);
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: "Skip" }).click();
  await a.getByLabel("Group name").fill("Plans");
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await expect(a.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await send(a, "Where to?");

  const row = (p: Page) => p.locator(".chat-row", { hasText: "Plans" });
  const box = (p: Page, where = ".chat") => p.locator(`${where} .composer textarea`).last();
  await signIn(b, name);
  await expect(row(b)).toBeVisible({ timeout: 30_000 });
  await b.getByText("Verify this device").first().click();
  await b.getByRole("button", { name: "Use recovery key" }).click();
  await b.locator(".dialog input").fill(key);
  await b.getByRole("button", { name: "Unlock history" }).click();
  await expect(b.locator(".dialog")).toHaveCount(0, { timeout: 30_000 });
  // Someone who only knows the password.
  await signIn(c, name);
  await expect(row(c)).toBeVisible({ timeout: 30_000 });
  await a.waitForTimeout(3000);

  // Written on one, there on the other, in the list and in the chat.
  await box(a).fill("To the mountains, perh");
  await expect(row(b)).toContainText("Draft: To the mountains, perh", { timeout: 20_000 });
  await row(b).click();
  await expect(box(b)).toHaveValue("To the mountains, perh");
  // Finished there, and both have the chat open.
  await box(b).fill("To the mountains, perhaps?");
  await expect(box(a)).toHaveValue("To the mountains, perhaps?", { timeout: 20_000 });
  // Sent, so it's gone everywhere.
  await box(b).press("Enter");
  await expect(message(a, "To the mountains, perhaps?")).toBeVisible({ timeout: 15_000 });
  await expect(box(a)).toHaveValue("", { timeout: 15_000 });

  // The same in a thread, and also for a device that was away.
  await b.context().setOffline(true);
  await openMenuOf(a, "Where to?");
  await a.getByRole("menuitem", { name: "Reply in thread" }).click();
  await box(a, ".info-pane").fill("In a thread");
  await a.waitForTimeout(6000);
  await b.context().setOffline(false);
  await openMenuOf(b, "Where to?");
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  await expect(box(b, ".info-pane")).toHaveValue("In a thread", { timeout: 30_000 });

  await expect(row(c)).not.toContainText("Draft");
  expect(seen.some((s) => s.includes("sendToDevice"))).toBe(true);
  expect(seen.filter((s) => /mountains|In a thread|app\.kite\.draft/.test(s))).toEqual([]);

  // Signing out clears the drafts here, not there.
  await a.keyboard.press("Escape");
  await a.locator(".tab-bar").getByText("Settings").click();
  await a.locator(".row", { hasText: "Sign out" }).last().click();
  await a.locator(".dialog").getByRole("button", { name: "Sign out" }).click();
  await expect(a.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 20_000 });
  await b.waitForTimeout(3000);
  await expect(box(b, ".info-pane")).toHaveValue("In a thread");
});
