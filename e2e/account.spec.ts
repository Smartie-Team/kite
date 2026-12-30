import { expect, test, type Page } from "@playwright/test";
import { newPage, PASSWORD, signUp, startChat, uniqueName } from "./helpers";
import { World } from "./world";

/** What someone changes about their account. The server and other people have the last word on whether it worked. */
const NEXT = "another-kite-password";
const login = async (user: string, password: string) => {
  const res = await fetch("http://localhost:8008/_matrix/client/v3/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "m.login.password", identifier: { type: "m.id.user", user }, password }) });
  return res.ok;
};
async function profile(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).first().click();
  await page.locator(".me").click();
}

test("a new password works, the old one doesn't, and other devices are signed out", async ({ browser }) => {
  const page = await newPage(browser);
  const name = uniqueName("pia");
  await signUp(page, name);
  const world = await World.create("localhost:8008", name);
  await profile(page);
  await page.locator(".row", { hasText: "Change password" }).click();
  const dialog = page.getByRole("dialog", { name: "Change password" });
  await dialog.getByLabel("New password", { exact: true }).fill(NEXT);
  await dialog.getByLabel("Repeat new password").fill(`${NEXT}-`);
  await dialog.getByRole("button", { name: "Change" }).click();
  await expect(dialog).toContainText("The passwords don't match");
  await dialog.getByLabel("Repeat new password").fill(NEXT);
  await dialog.getByText("Sign out my other devices").click();
  await dialog.getByRole("button", { name: "Change" }).click();
  // Someone else at an unlocked computer gets no further than this.
  const password = page.getByRole("dialog", { name: "Confirm it's you" }).getByLabel("Password");
  await password.fill("not-my-password");
  await password.press("Enter");
  await expect(dialog).toContainText(/invalid|wrong/i, { timeout: 15_000 });
  expect(await login(name, PASSWORD)).toBe(true);
  await dialog.getByRole("button", { name: "Change" }).click();
  await password.fill(PASSWORD);
  await password.press("Enter");
  await expect(page.getByText("Password changed")).toBeVisible({ timeout: 15_000 });
  await expect(dialog).toHaveCount(0);
  expect(await login(name, NEXT)).toBe(true);
  expect(await login(name, PASSWORD)).toBe(false);
  const old = await fetch("http://localhost:8008/_matrix/client/v3/account/whoami", { headers: { Authorization: `Bearer ${world.me.token}` } });
  expect(old.status).toBe(401);
  // This one stays.
  await page.reload();
  await expect(page.getByRole("button", { name: "Settings" }).first()).toBeVisible({ timeout: 20_000 });
});

test("a new name shows for others, and a device that's signed out is gone", async ({ browser }) => {
  const [a, b] = [await newPage(browser), await newPage(browser)];
  const [pia, ben] = [uniqueName("pia"), uniqueName("ben")];
  await Promise.all([signUp(a, pia), signUp(b, ben)]);
  await startChat(a, b, ben);
  await profile(a);
  await a.getByRole("textbox", { name: "Name", exact: true }).fill("Pia Paula");
  await a.getByRole("button", { name: "Save", exact: true }).click();
  await expect(b.locator(".chat-row", { hasText: "Pia Paula" })).toBeVisible({ timeout: 20_000 });
  await expect(a.locator(".me")).toContainText("Pia Paula");

  const world = await World.create("localhost:8008", pia);
  await a.getByRole("button", { name: "Back" }).first().click().catch(() => undefined);
  await a.locator(".row", { hasText: "Devices" }).first().click();
  const phone = a.locator(".row", { hasText: "Old phone" });
  await expect(phone).toBeVisible({ timeout: 15_000 });
  await phone.click();
  await a.getByRole("menuitem", { name: "Rename" }).click();
  await a.locator(".dialog input").fill("Kitchen phone");
  await a.locator(".dialog").getByRole("button", { name: "Save" }).click();
  await a.locator(".row", { hasText: "Kitchen phone" }).click();
  await a.getByRole("menuitem", { name: "Sign out" }).click();
  await a.locator(".dialog").getByRole("button", { name: /Sign out/ }).click();
  const password = a.getByRole("dialog", { name: "Confirm it's you" }).getByLabel("Password");
  await password.fill(PASSWORD);
  await password.press("Enter");
  await expect(a.locator(".row", { hasText: "Kitchen phone" })).toHaveCount(0, { timeout: 15_000 });
  const old = await fetch("http://localhost:8008/_matrix/client/v3/account/whoami", { headers: { Authorization: `Bearer ${world.me.token}` } });
  expect(old.status).toBe(401);
});

test("deleting an account takes the right address and password, and leaves nothing on the device", async ({ browser }) => {
  const [a, b] = [await newPage(browser), await newPage(browser)];
  const [pia, ben] = [uniqueName("pia"), uniqueName("ben")];
  await Promise.all([signUp(a, pia), signUp(b, ben)]);
  await startChat(a, b, ben);
  await profile(a);
  await a.locator(".row", { hasText: "Delete account" }).click();
  const dialog = a.getByRole("dialog", { name: "Delete account" });
  const go = dialog.getByRole("button", { name: "Delete for good" });
  await expect(go).toBeDisabled();
  await dialog.getByLabel(/^Type/).fill(`@${ben}:localhost`);
  await expect(go).toBeDisabled();
  await dialog.getByLabel(/^Type/).fill(`@${pia}:localhost`);
  await go.click();
  const password = a.getByRole("dialog", { name: "Confirm it's you" }).getByLabel("Password");
  await expect(password).toBeVisible({ timeout: 15_000 });
  await a.getByRole("dialog", { name: "Confirm it's you" }).getByRole("button", { name: "Cancel" }).click();
  await expect(password).toHaveCount(0);
  await expect(dialog).not.toContainText("Cancelled");
  expect(await login(pia, PASSWORD)).toBe(true);
  await go.click();
  await password.fill(PASSWORD);
  await password.press("Enter");
  await expect(a.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 30_000 });
  expect(await login(pia, PASSWORD)).toBe(false);
  await expect(b.locator(".chat .service, .chat [class*=service]").filter({ hasText: /left/ })).toBeVisible({ timeout: 20_000 });
  const left = await a.evaluate(async (user) => {
    const names = (await indexedDB.databases()).map((d) => d.name ?? "");
    const stored = Object.entries(localStorage).filter(([k, v]) => `${k}${v}`.includes(user)).map(([k]) => k);
    return [...names.filter((n) => n.includes(user)), ...stored];
  }, pia);
  expect(left).toEqual([]);
});

test("a device that's signed out from another one asks to sign in, whatever was open", async ({ browser }) => {
  for (const what of ["a dialog", "a chat", "a page"]) {
    const page = await newPage(browser);
    const name = uniqueName("pia");
    await signUp(page, name);
    const world = await World.create("localhost:8008", name);
    const room = await world.addRoom("Harbour");
    await page.locator(`.chat-row[data-id="${room.id}"]`).click({ timeout: 20_000 });
    if (what === "a dialog") await page.getByRole("button", { name: /New message/ }).first().click();
    if (what === "a page") await profile(page);
    const mine = (await world.call("GET", "/devices", world.me)).devices.find((d: { display_name: string }) => d.display_name !== "Old phone").device_id;
    const url = "http://localhost:8008/_matrix/client/v3/delete_devices";
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${world.me.token}` };
    const { session } = await (await fetch(url, { method: "POST", headers, body: JSON.stringify({ devices: [mine] }) })).json() as { session: string };
    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify({ devices: [mine], auth: { type: "m.login.password", identifier: { type: "m.id.user", user: name }, password: PASSWORD, session } }) });
    expect(res.ok).toBe(true);
    await expect(page.getByRole("button", { name: "Sign in" }).first(), what).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Something broke")).toHaveCount(0);
    await expect(page.locator(".dialog")).toHaveCount(0);
  }
});
