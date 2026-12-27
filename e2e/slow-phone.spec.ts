import { expect, test, type Page } from "@playwright/test";
import { drag, hold, newPage, signUp, uniqueName } from "./helpers";

/** Holds back the server's answers to some requests, and says how many there were. */
async function slow(p: Page, url: RegExp, ms: number, refuse = false) {
  const seen = { count: 0 };
  await p.route(url, async (route) => {
    if (route.request().method() === "OPTIONS") return route.continue();
    seen.count++;
    await new Promise((r) => setTimeout(r, ms));
    if (refuse) return route.fulfill({ status: 403, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ errcode: "M_FORBIDDEN", error: "Not today" }) });
    return route.continue();
  });
  return seen;
}
const newGroup = async (p: Page, name: string) => {
  await p.getByRole("button", { name: /New message/ }).first().click();
  await p.locator(".row", { hasText: "New group" }).click();
  await p.getByRole("button", { name: "Skip" }).click();
  await p.getByLabel("Group name").fill(name);
  await p.getByRole("button", { name: "Create", exact: true }).click();
  await expect(p.locator(".chat-header", { hasText: name })).toBeVisible({ timeout: 15_000 });
  await p.locator(".back-btn").first().click();
};

test("a new chat on a slow server shows that it's coming, and quick taps don't make two", async ({ browser }) => {
  const other = uniqueName("nia");
  await signUp(await newPage(browser), other);
  const a = await newPage(browser, { serviceWorkers: "block" });
  await signUp(a, uniqueName("ola"));
  const made = await slow(a, /\/createRoom/, 1500);
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".dialog input").first().fill(`@${other}:localhost`);
  const row = a.locator(".dialog .row", { hasText: other }).first();
  await row.waitFor();
  await row.evaluate((el) => { const b = (el.matches("button") ? el : el.querySelector("button") ?? el) as HTMLElement; b.click(); b.click(); });
  await expect(a.getByText("Opening…")).toBeVisible({ timeout: 1000 });
  await expect(a.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await expect(a.getByText("Opening…")).toHaveCount(0);
  expect(made.count).toBe(1);
});

test("when the server refuses a new chat, it says why and leaves everything where it was", async ({ browser }) => {
  const other = uniqueName("pam");
  await signUp(await newPage(browser), other);
  const a = await newPage(browser, { serviceWorkers: "block" });
  await signUp(a, uniqueName("quinn"));
  await slow(a, /\/createRoom/, 600, true);
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".dialog input").first().fill(`@${other}:localhost`);
  await a.locator(".dialog .row", { hasText: other }).first().click();
  await expect(a.locator(".toast")).toContainText("Not today", { timeout: 5000 });
  await expect(a.getByText("Opening…")).toHaveCount(0);
  await expect(a.locator(".dialog input").first()).toHaveValue(`@${other}:localhost`);
});

test("a pin shows at once, and goes back if the server refuses it", async ({ browser }) => {
  const a = await newPage(browser, { serviceWorkers: "block" });
  await signUp(a, uniqueName("rui"));
  await newGroup(a, "First");
  await newGroup(a, "Second");
  const rows = a.locator(".chat-row");
  await expect(rows.first()).toContainText("Second");
  await slow(a, /\/tags\/m\.favourite/, 2000, true);
  await hold(rows.filter({ hasText: "First" }), 600);
  await a.getByRole("menuitem", { name: "Pin", exact: true }).click();
  await expect(rows.first()).toContainText("First", { timeout: 1200 });
  await expect(a.locator(".toast")).toContainText("Not today", { timeout: 6000 });
  await expect(rows.first()).toContainText("Second");
});

test("a small dialog is a sheet that can be dragged away", async ({ browser }) => {
  const a = await newPage(browser);
  await signUp(a, uniqueName("sol"));
  await newGroup(a, "Club");
  await a.locator(".chat-row:visible", { hasText: "Club" }).click();
  await a.getByRole("button", { name: "Attach" }).first().click();
  await a.getByText("Poll", { exact: true }).first().click();
  const poll = a.getByRole("dialog", { name: "New poll" });
  await expect(poll).toBeVisible();
  const bottom = () => poll.evaluate((el) => Math.round(innerHeight - el.getBoundingClientRect().bottom));
  await expect.poll(bottom).toBe(0);
  await drag(poll.locator("h2"), 200, 202, { dy: 40 });
  await expect.poll(bottom, { message: "a small drag springs back" }).toBe(0);
  await drag(poll.locator("h2"), 200, 202, { dy: 380 });
  await expect(poll).toHaveCount(0);
});
