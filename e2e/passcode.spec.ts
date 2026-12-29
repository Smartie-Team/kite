import { expect, test, type Browser, type Page } from "@playwright/test";
import { message, newPage, send, signUp, uniqueName } from "./helpers";
import { choose, devices, isIn, locked, menu, openPasscode, stored } from "./passcodes";

const code = (page: Page) => page.getByLabel("Passcode", { exact: true });
/** Two accounts, the second one open, and a main passcode. */
async function twoAccounts(browser: Browser): Promise<{ page: Page; first: string; second: string }> {
  const page = await newPage(browser);
  const [first, second] = [uniqueName("work"), uniqueName("home")];
  await signUp(page, first);
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "Saved Messages" }).click();
  await expect(page.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await send(page, "A note from work");
  await expect(message(page, "A note from work").locator(".checks:not(.sending)")).toBeVisible({ timeout: 15_000 });
  await page.locator(".composer textarea").fill("Half a thought");
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "Add account" }).click();
  await expect(page.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  await signUp(page, second);
  await openPasscode(page);
  await page.getByRole("button", { name: "Set a passcode" }).click();
  await choose(page, "111111");
  return { page, first, second };
}

test("each account can have its own passcode, and that one leads to it", async ({ browser }) => {
  test.setTimeout(150_000);
  const { page, first, second } = await twoAccounts(browser);
  expect(await stored(page)).not.toContain("Half a thought");
  await page.locator(".settings-page .row", { hasText: `@${first}:` }).click();
  await menu(page, "Set a passcode");
  // One that's in use would leave open which account is meant.
  await page.getByLabel("New passcode").fill("111111");
  await expect(page.getByText("already uses this passcode")).toBeVisible();
  await choose(page, "222222");
  await expect(page.locator(".settings-page .row", { hasText: `@${first}:` })).toContainText("Own");

  await page.reload();
  await locked(page);
  await code(page).fill("222222");
  await isIn(page, first);
  await page.locator(".row", { hasText: "Saved Messages" }).click();
  await expect(page.locator(".composer textarea")).toHaveValue("Half a thought", { timeout: 15_000 });

  // From one to the other inside Kite, it asks. The passcode of this account isn't enough.
  await isIn(page, first);
  await page.locator(".pane .row", { hasText: `@${second}:` }).click();
  await code(page).fill("222222");
  await expect(page.getByText("for another account")).toBeVisible();
  await code(page).fill("111111");
  await isIn(page, second);
  await page.reload();
  await locked(page);

  // Nor does closing Kite give anyone more attempts.
  for (let i = 0; i < 5; i++) {
    await code(page).fill("999999");
    await expect(page.locator(".code-error")).toContainText(i < 4 ? "Wrong passcode" : "Too many attempts");
  }
  await page.reload();
  await expect(page.locator(".code-error")).toContainText("Too many attempts", { timeout: 15_000 });
  await code(page).fill("111111").catch(() => undefined);
  await locked(page);
});

test("forgetting the passcode doesn't open another account", async ({ browser }) => {
  test.setTimeout(150_000);
  const { page, first, second } = await twoAccounts(browser);
  await page.reload();
  await locked(page);
  await page.waitForTimeout(3000);
  await page.getByRole("button", { name: "Forgot passcode?" }).click();
  await expect(page.getByText(/stays locked until/)).toBeVisible();
  await page.locator(".dialog").getByRole("button", { name: "Sign out" }).click();
  await expect.poll(() => stored(page).catch(() => second), { timeout: 20_000 }).not.toContain(second);
  await locked(page);
  await code(page).fill("111111");
  await isIn(page, first);
});

test("one passcode deletes everything, also where Kite asks for another reason", async ({ browser }) => {
  test.setTimeout(150_000);
  const { page, first, second } = await twoAccounts(browser);
  await page.locator(".row", { hasText: "Delete everything" }).click();
  await expect(page.locator(".code-page")).toContainText("without asking");
  await choose(page, "666666");
  expect(await devices(page, first)).toBe(1);
  // Not on the lock screen, but in front of the settings.
  await page.getByRole("button", { name: "Back" }).click();
  await page.locator(".row", { hasText: "Passcode lock" }).click();
  await code(page).fill("666666");
  await expect(page.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  const left = await stored(page);
  expect(left).not.toContain(first);
  expect(left).not.toContain(second);
  expect(left).not.toMatch(/kite\.(session|codes|lock|tries|sealKey|erasing|drafts)|kite-(media|threads|history|crypto)/);
  expect([await devices(page, first), await devices(page, second)]).toEqual([0, 0]);
  await page.reload();
  await expect(page.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 15_000 });
});

test("another one keeps a single account and deletes the rest", async ({ browser }) => {
  test.setTimeout(150_000);
  const { page, first, second } = await twoAccounts(browser);
  await page.locator(".row", { hasText: "Keep only one account" }).click();
  await menu(page, new RegExp(first));
  await choose(page, "777777");
  await page.reload();
  await locked(page);
  await code(page).fill("777777");
  await isIn(page, first);
  await expect(page.locator(".row", { hasText: `@${second}:` })).toHaveCount(0);
  await page.locator(".row", { hasText: "Saved Messages" }).click();
  await expect(message(page, "A note from work")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".composer textarea")).toHaveValue("Half a thought");
  const left = await stored(page);
  expect(left).not.toContain(second);
  expect(left).not.toContain("kite.erasing");
  expect([await devices(page, first), await devices(page, second)]).toEqual([1, 0]);
  // From now on it's an ordinary passcode, and the settings don't tell that there was more.
  await openPasscode(page);
  await code(page).fill("777777");
  await expect(page.locator(".row", { hasText: "Delete everything" })).toContainText("Off");
  await expect(page.getByText("Keep only one account")).toHaveCount(0);
  await page.reload();
  await locked(page);
  await code(page).fill("111111");
  await expect(page.getByText("Wrong passcode")).toBeVisible();
});

test("without the account it keeps, that passcode still deletes the rest", async ({ browser }) => {
  test.setTimeout(150_000);
  const { page, first, second } = await twoAccounts(browser);
  const row = page.locator(".row", { hasText: "Keep only one account" });
  await row.click();
  await menu(page, new RegExp(second));
  await choose(page, "777777");
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "Sign out" }).click();
  // Whoever is watching mustn't learn that there is such a passcode.
  await expect(page.locator(".dialog")).toContainText("recovery key", { timeout: 30_000 });
  await expect(page.locator(".dialog")).not.toContainText("passcode");
  await page.waitForTimeout(800);
  await page.locator(".dialog").getByRole("button", { name: "Sign out" }).click();
  await isIn(page, first);
  await openPasscode(page);
  await code(page).fill("111111");
  await expect(row).toContainText("so this deletes everything");
  await page.reload();
  await locked(page);
  await code(page).fill("777777");
  await expect(page.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  const left = await stored(page);
  expect(left).not.toContain(first);
  expect(left).not.toMatch(/kite\.(session|codes|lock|tries|sealKey|erasing|drafts)|kite-(media|threads|history|crypto)/);
  expect([await devices(page, first), await devices(page, second)]).toEqual([0, 0]);
});

test("deleting that was cut short goes on with the next start", async ({ browser }) => {
  const page = await newPage(browser);
  const name = uniqueName("cut");
  await signUp(page, name);
  await page.evaluate(() => localStorage.setItem("kite.erasing", JSON.stringify({ gone: JSON.parse(localStorage.getItem("kite.accounts")!) as unknown })));
  await page.reload();
  await expect(page.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1000);
  expect(await stored(page)).not.toContain(name);
});

test("signing out leaves no pictures behind", async ({ browser }) => {
  const page = await newPage(browser);
  await signUp(page, uniqueName("pics"));
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "Saved Messages" }).click();
  await expect(page.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await page.locator("input[type=file][accept*=image]").first().setInputFiles({ name: "dot.gif", mimeType: "image/gif", buffer: Buffer.from("R0lGODlhAQABAIAAAP8AAAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==", "base64") });
  await page.locator(".dialog").getByRole("button", { name: /^Send/ }).click();
  await expect(page.locator(".message.own .checks:not(.sending)").last()).toBeVisible({ timeout: 15_000 });
  const kept = () => page.evaluate(() => new Promise<number>((resolve, reject) => {
    const req = indexedDB.open("kite-media");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("blobs")) return db.close(), resolve(0);
      const count = db.transaction("blobs").objectStore("blobs").count();
      count.onsuccess = () => (db.close(), resolve(count.result));
    };
  }));
  await page.reload(); // Then it comes from the server, and is kept.
  await page.locator(".chat-row", { hasText: "Saved Messages" }).first().click().catch(() => undefined);
  await expect.poll(kept, { timeout: 20_000 }).toBeGreaterThan(0);
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "Sign out" }).click();
  await page.locator(".dialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 30_000 });
  expect(await kept()).toBe(0);
});
