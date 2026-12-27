import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { message, newPage, PASSWORD, send, uniqueName } from "./helpers";
import { fakeCamera, openLinkDevice, openQrOnNewDevice as openQr, pointCamera } from "./qr";

/** Needs the second homeserver: `dev/oauth/setup.sh`. */
const SERVER = "localhost:8009";
test.beforeAll(async () => {
  const up = await fetch(`http://${SERVER}/health`).then((r) => r.ok, () => false);
  test.skip(!up, "Start the OAuth homeserver with dev/oauth/setup.sh");
});

const createUser = (name: string) =>
  execFileSync("docker", ["exec", "kite-dev-mas-1", "mas-cli", "manage", "register-user", "--yes", "--password", PASSWORD, name], { stdio: "ignore" });

/** Fills in whichever pages the sign-in service shows, until it is done with us. */
async function approve(page: Page, name: string, finished: () => Promise<boolean>, userCode = "") {
  for (let i = 0; i < 60 && !(await finished()); i++) {
    const username = page.locator("input[name=username]");
    if (await username.isVisible().catch(() => false)) {
      await username.fill(name);
      await page.locator("input[name=password]").fill(PASSWORD);
      await page.locator("form button[type=submit]").first().click();
    } else {
      const code = page.locator("input[name=code]");
      if (await code.isVisible().catch(() => false)) await code.fill(userCode);
      const mine = page.locator("input[name=confirm_device]");
      if (await mine.isVisible().catch(() => false)) await mine.check();
      const go = page.getByRole("button", { name: /^(Continue|Grant access)$/ }).first();
      if (await go.isVisible().catch(() => false)) await go.click().catch(() => undefined);
    }
    await page.waitForTimeout(400);
  }
}

const openQrOnNewDevice = (page: Page) => openQr(page, SERVER);

test("signs in through the server's own page, then links devices by QR code", async ({ browser }) => {
  test.setTimeout(180_000);
  const name = uniqueName("quinn");
  createUser(name);
  const old = await newPage(browser);
  await fakeCamera(old);
  // Message keys reach the backup late, as they can in real life. The new device has to look for them again.
  let letKeysThrough = () => {};
  const held = new Promise<void>((resolve) => (letKeysThrough = resolve));
  await old.route(/\/room_keys\/keys/, async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.continue();
  });

  await test.step("browser sign-in", async () => {
    await old.goto("/");
    await old.getByRole("button", { name: "Sign in" }).click();
    await old.getByLabel("Homeserver").fill(SERVER);
    await old.getByRole("button", { name: "Continue", exact: true }).click({ timeout: 15_000 });
    const home = () => old.locator(".tab-bar, .recovery-key").first().isVisible().catch(() => false);
    await approve(old, name, home);
    await old.getByText("I've saved it").click({ timeout: 30_000 });
    await old.getByRole("button", { name: "Done" }).click();
    await old.locator(".tab-bar").getByText("Settings").click();
    await old.locator(".row", { hasText: "Saved Messages" }).click();
    await send(old, "Written before linking");
    await expect(message(old, "Written before linking").locator(".checks")).toBeVisible();
  });
  const expired = Date.now() + 65_000;

  const link = async (page: Page, shows: Page, scans: Page) => {
    await pointCamera(scans, shows);
    const digits = await scans.getByTestId("digits").innerText({ timeout: 20_000 });
    expect(digits).toMatch(/^\d\d$/);
    await shows.getByLabel("Two-digit number").fill(digits);
    const userCode = await page.getByTestId("user-code").innerText({ timeout: 20_000 });
    const popup = old.context().waitForEvent("page");
    await old.getByRole("button", { name: "Continue", exact: true }).click({ timeout: 20_000 });
    await approve(await popup, name, () => page.locator(".tab-bar").isVisible().catch(() => false), userCode);
    await expect(page.locator(".tab-bar")).toBeVisible({ timeout: 30_000 });
    await expect(old.getByText("The new device is signed in")).toBeVisible({ timeout: 20_000 });
    await old.getByRole("button", { name: "Done" }).click();
    await page.locator(".chat-row").first().click({ timeout: 20_000 });
    letKeysThrough();
    await expect(message(page, "Written before linking")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Verify this device")).toHaveCount(0);
  };

  await test.step("the new device scans", async () => {
    const page = await newPage(browser);
    await fakeCamera(page);
    await openLinkDevice(old);
    await openQrOnNewDevice(page);
    await page.getByRole("button", { name: "Scan a code" }).click();
    await link(page, old, page);
  });
  await test.step("the signed-in device scans", async () => {
    const page = await newPage(browser);
    await openQrOnNewDevice(page);
    await openLinkDevice(old);
    await old.getByRole("button", { name: "Scan a code" }).click();
    await link(page, page, old);
  });
  await test.step("a wrong number stops the link", async () => {
    const page = await newPage(browser);
    await fakeCamera(page);
    await openLinkDevice(old);
    await openQrOnNewDevice(page);
    await page.getByRole("button", { name: "Scan a code" }).click();
    await pointCamera(page, old);
    const digits = await page.getByTestId("digits").innerText({ timeout: 20_000 });
    await old.getByLabel("Two-digit number").fill(digits === "00" ? "11" : "00");
    await expect(old.getByText("The numbers don't match")).toBeVisible();
    await expect(page.locator(".tab-bar")).toHaveCount(0);
    await old.getByRole("button", { name: "Close" }).click();
  });
  await test.step("the session outlives its first access token", async () => {
    await old.waitForTimeout(Math.max(0, expired - Date.now()));
    await old.reload();
    await old.locator(".chat-row").first().click({ timeout: 30_000 });
    await send(old, "Still signed in");
    await expect(message(old, "Still signed in").locator(".checks.read")).toBeVisible({ timeout: 20_000 });
  });
});
