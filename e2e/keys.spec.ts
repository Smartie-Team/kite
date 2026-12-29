import { expect, test, type Page } from "@playwright/test";
import { message, newPage, PASSWORD, send, signIn, signUp, uniqueName } from "./helpers";
import { choose, locked, openPasscode } from "./passcodes";

const HS = "http://localhost:8008/_matrix/client/v3";
const settings = (page: Page) => page.locator(".tab-bar").getByText("Settings").click();
async function saved(page: Page): Promise<void> {
  await settings(page);
  await page.locator(".row", { hasText: "Saved Messages" }).click();
  await expect(page.locator(".composer")).toBeVisible({ timeout: 15_000 });
}

test("signing in to an account that's already here keeps the keys it had", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await newPage(browser);
  const name = uniqueName("twice");
  await signUp(page, name);
  await saved(page);
  await send(page, "Only this device knows");
  await expect(message(page, "Only this device knows").locator(".checks:not(.sending)")).toBeVisible({ timeout: 15_000 });
  const device = () => page.evaluate(() => (JSON.parse(localStorage.getItem("kite.accounts")!) as { deviceId: string }[]).map((a) => a.deviceId));
  const [before] = await device();

  await settings(page);
  await page.locator(".row", { hasText: "Add account" }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible({ timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  // The backup must have no part in this.
  await page.route("**/room_keys/keys**", (r) => (r.request().method() === "GET" ? r.abort() : r.continue()));
  await signIn(page, name);
  await expect(page.locator(".banner", { hasText: "Verify this device" })).toBeVisible({ timeout: 30_000 });
  const after = await device();
  expect(after).toHaveLength(1);
  expect(after[0]).not.toBe(before);
  await saved(page);
  await expect(message(page, "Only this device knows")).toBeVisible({ timeout: 20_000 });
  // Nothing of the old device stays behind.
  await expect.poll(() => page.evaluate(async (id) => [...(await indexedDB.databases()).map((d) => d.name!), ...Object.keys(localStorage)].filter((n) => n.includes(id) || n.startsWith("kite.left")), before!)).toEqual([]);
});

test("a backup from before, on an account without an identity, survives signing in", async ({ browser, request }) => {
  const name = uniqueName("old");
  const first = await request.post(`${HS}/register`, { data: { username: name, password: PASSWORD, auth: { type: "m.login.dummy" } } });
  const { access_token } = (await first.json()) as { access_token: string };
  const headers = { Authorization: `Bearer ${access_token}` };
  const made = await request.post(`${HS}/room_keys/version`, { headers, data: { algorithm: "m.megolm_backup.v1.curve25519-aes-sha2", auth_data: { public_key: "hSDwCYkwp1R0i33ctD73Wg2/Og0mOBr066SpjqqbTmo", signatures: {} } } });
  const { version } = (await made.json()) as { version: string };

  const page = await newPage(browser);
  await signIn(page, name);
  await expect(page.locator(".banner", { hasText: "Unlock your older messages" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".recovery-key")).toHaveCount(0);
  expect(((await (await request.get(`${HS}/room_keys/version`, { headers })).json()) as { version: string }).version).toBe(version);
});

test("signing out says what it costs, and a link waits until Kite is unlocked", async ({ browser, request }) => {
  test.setTimeout(120_000);
  const page = await newPage(browser);
  await signUp(page, uniqueName("leaver"));
  await saved(page);
  await send(page, "A last word");
  await settings(page);
  const signOut = page.locator(".row", { hasText: "Sign out" });
  const dialog = page.locator(".dialog");
  await signOut.click();
  // The key to the message that was just sent takes a while to get there.
  await expect(dialog).toContainText("You'll need your recovery key", { timeout: 30_000 });
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // Somebody deletes the backup.
  const token = await page.evaluate(() => (JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith("kite.session."))!)!) as { accessToken: string }).accessToken);
  const headers = { Authorization: `Bearer ${token}` };
  const { version } = (await (await request.get(`${HS}/room_keys/version`, { headers })).json()) as { version: string };
  await request.delete(`${HS}/room_keys/version/${version}`, { headers });
  await signOut.click();
  await expect(dialog).toContainText("You have no recovery key", { timeout: 30_000 });
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await openPasscode(page);
  await page.getByRole("button", { name: "Set a passcode" }).click();
  await choose(page, "111111");
  await page.goto("/#/!nowhere:localhost");
  await page.reload();
  await page.goto("about:blank");
  await page.goto("/#/!nowhere:localhost");
  await locked(page);
  await page.waitForTimeout(3000);
  await expect(dialog).toHaveCount(0);
  await page.getByLabel("Passcode", { exact: true }).fill("111111");
  await expect(dialog).toBeVisible({ timeout: 15_000 });
});

test("closing Kite in the middle of signing in again doesn't lock it out", async ({ browser }) => {
  const page = await newPage(browser);
  await signUp(page, uniqueName("cut"));
  await saved(page);
  await send(page, "Before the cut");
  await expect(message(page, "Before the cut").locator(".checks:not(.sending)")).toBeVisible({ timeout: 15_000 });
  // The Keychain already has the new device, the list of accounts still names one from before.
  await page.evaluate(() => {
    const [a, ...rest] = JSON.parse(localStorage.getItem("kite.accounts")!) as { deviceId: string }[];
    localStorage.setItem("kite.accounts", JSON.stringify([{ ...a, deviceId: "BEFORE" }, ...rest]));
  });
  await page.reload();
  await saved(page);
  await expect(message(page, "Before the cut")).toBeVisible({ timeout: 20_000 });
});
