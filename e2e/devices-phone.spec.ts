import { expect, test } from "@playwright/test";
import { newPage, PASSWORD, signIn, signUp, uniqueName } from "./helpers";

test("the list of devices follows what happens elsewhere, without leaving the screen", async ({ browser }) => {
  const name = uniqueName("xena");
  const a = await newPage(browser);
  const [keys] = await Promise.all([a.waitForResponse((r) => r.url().includes("/keys/upload")), signUp(a, name)]);
  const host = new URL(keys.url()).origin;
  const signInElsewhere = async (label: string) => {
    const res = await a.request.post(`${host}/_matrix/client/v3/login`, { data: { type: "m.login.password", identifier: { type: "m.id.user", user: name }, password: PASSWORD, initial_device_display_name: label } });
    return (await res.json() as { access_token: string }).access_token;
  };
  const token = await signInElsewhere("Old tablet");
  await a.locator(".tab-bar").getByText("Settings").click();
  await a.locator(".row", { hasText: "Devices" }).click();
  const tablet = a.locator(".row", { hasText: "Old tablet" });
  await expect(tablet).toBeVisible({ timeout: 15_000 });

  // Servers with their own sign-in page end sessions there. All Kite notices is that the person is back.
  await a.request.post(`${host}/_matrix/client/v3/logout`, { headers: { authorization: `Bearer ${token}` }, data: {} });
  await a.evaluate(() => void window.dispatchEvent(new Event("focus")));
  await expect(tablet).toHaveCount(0, { timeout: 8000 });

  // A bad connection at that moment leaves the list alone.
  await a.context().setOffline(true);
  await a.evaluate(() => void window.dispatchEvent(new Event("focus")));
  await a.waitForTimeout(1500);
  await expect(a.getByText("This device")).toBeVisible();
  await a.context().setOffline(false);

  // Another Kite signs in and out while this screen is open.
  const rows = a.locator(".page-column .row", { hasText: /erified|No encryption/ });
  await expect(rows).toHaveCount(1);
  const b = await newPage(browser);
  await signIn(b, name);
  await expect(rows).toHaveCount(2, { timeout: 30_000 });
});
