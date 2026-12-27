import { expect, test, type Page } from "@playwright/test";
import { message, newPage, PASSWORD, signIn, signUp, uniqueName } from "./helpers";

const openAppearance = async (p: Page) => {
  await p.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Settings/ }).click();
  await p.locator(".row", { hasText: "Appearance" }).click();
};
const pick = async (p: Page, emoji: string) => {
  await p.locator(".row", { hasText: "Quick reaction" }).click();
  await p.locator(".dialog .emoji-grid button", { hasText: emoji }).first().click();
  await expect(p.locator(".row", { hasText: "Quick reaction" })).toContainText(emoji);
};

test("settings chosen on one device are there on the other", async ({ browser }) => {
  const name = uniqueName("syn");
  const a = await newPage(browser, { serviceWorkers: "block" });
  await signUp(a, name);
  const b = await newPage(browser, { serviceWorkers: "block" });
  await signIn(b, name);
  await expect(b.locator(".tab-bar")).toBeVisible({ timeout: 30_000 });

  // A message on the second device that's already drawn, with the heart next to it.
  const call = async (method: string, path: string, token: string | null, body: unknown) =>
    (await fetch(`http://localhost:8008/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json() as Promise<Record<string, string>>;
  const { access_token } = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { room_id } = await call("POST", "/createRoom", access_token!, { name: "Thumbs", preset: "private_chat", invite: [`@${name}:localhost`] });
  await call("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/m.room.message/1`, access_token!, { msgtype: "m.text", body: "Good idea?" });
  await b.locator(".chat-row", { hasText: "Thumbs" }).click({ timeout: 20_000 });
  await b.getByRole("button", { name: /^Join/ }).click();
  await expect(message(b, "Good idea?").locator(".hover-react")).toHaveText("❤️", { timeout: 15_000 });

  await openAppearance(a);
  await pick(a, "👍");
  await a.getByRole("switch", { name: "Calls" }).click();
  await expect(a.locator(".tab-bar").getByText("Calls")).toHaveCount(0);
  await expect(message(b, "Good idea?").locator(".hover-react")).toHaveText("👍", { timeout: 15_000 });
  await expect(b.locator(".tab-bar").getByText("Calls")).toHaveCount(0);

  // The size of the text is a matter of the screen.
  const size = (p: Page) => p.evaluate(() => document.documentElement.style.getPropertyValue("--text-size"));
  await a.getByLabel(/Text size/).fill("22");
  await a.waitForTimeout(2500);
  expect([await size(a), await size(b)]).toEqual(["22px", "16px"]);

  // Changed without a network, it arrives later, also after a restart, and nothing older undoes it.
  await a.route("**/account_data/app.kite.settings", (r) => r.abort());
  await pick(a, "🔥");
  await a.waitForTimeout(1500);
  await a.reload();
  await expect(a.locator(".tab-bar")).toBeVisible({ timeout: 20_000 });
  await a.waitForTimeout(2000);
  await expect(message(b, "Good idea?").locator(".hover-react")).toHaveText("👍");
  await a.unroute("**/account_data/app.kite.settings");
  await a.reload();
  await expect(message(b, "Good idea?").locator(".hover-react")).toHaveText("🔥", { timeout: 20_000 });

  // A new device starts with them.
  const c = await newPage(browser, { serviceWorkers: "block" });
  await signIn(c, name);
  await expect(c.locator(".tab-bar")).toBeVisible({ timeout: 30_000 });
  await expect(c.locator(".tab-bar").getByText("Calls")).toHaveCount(0);
  await openAppearance(c);
  await expect(c.locator(".row", { hasText: "Quick reaction" })).toContainText("🔥");
});
