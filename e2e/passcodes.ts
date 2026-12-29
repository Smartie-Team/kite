import { expect, type Page } from "@playwright/test";
import { PASSWORD } from "./helpers";

export const HS = "http://localhost:8008";
/** Settings, Privacy, Passcode lock. */
export async function openPasscode(page: Page): Promise<void> {
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "Privacy and security" }).click();
  await page.locator(".row", { hasText: "Passcode lock" }).click();
}
/** On the page that asks twice. */
export async function choose(page: Page, code: string): Promise<void> {
  await page.getByLabel("New passcode").fill(code);
  await page.getByLabel("Repeat passcode").fill(code);
  await expect(page.getByLabel(/^(New|Repeat) passcode/)).toHaveCount(0, { timeout: 10_000 });
}
/** The first passcode with several accounts: one for all of them. */
export async function setForAll(page: Page, code: string): Promise<void> {
  await openPasscode(page);
  await page.getByRole("button", { name: "One passcode for all accounts" }).click();
  await choose(page, code);
  await page.getByRole("button", { name: "Done" }).click();
}
export const menu = (page: Page, label: string | RegExp) => page.locator(".menu").getByRole("button", { name: label }).or(page.locator(".menu").getByRole("menuitem", { name: label })).first().click();
export const locked = (page: Page) => expect(page.getByText("Enter your passcode")).toBeVisible({ timeout: 20_000 });
/** Who is signed in where, by their own names in Settings. */
export async function isIn(page: Page, name: string): Promise<void> {
  // Kite may be about to start again with this account, and the page before that looks the same.
  await expect(async () => {
    await page.locator(".tab-bar").getByText("Settings").click({ timeout: 3000 });
    await expect(page.locator(".me")).toContainText(`@${name}:`, { timeout: 3000 });
  }).toPass({ timeout: 45_000 });
}
/** The devices the server knows of, by asking as one that signs in for that. */
export async function devices(page: Page, name: string): Promise<number> {
  const login = await page.request.post(`${HS}/_matrix/client/v3/login`, { data: { type: "m.login.password", identifier: { type: "m.id.user", user: name }, password: PASSWORD } });
  const { access_token } = (await login.json()) as { access_token: string };
  const headers = { authorization: `Bearer ${access_token}` };
  const { devices: all } = (await (await page.request.get(`${HS}/_matrix/client/v3/devices`, { headers })).json()) as { devices: unknown[] };
  await page.request.post(`${HS}/_matrix/client/v3/logout`, { headers, data: {} });
  return all.length - 1;
}
/** Everything the page has on the device, as text. */
export const stored = (page: Page) => page.evaluate(async () => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage }, databases: (await indexedDB.databases()).map((d) => d.name) }));
