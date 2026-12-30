import { expect, test, type Locator, type Page } from "@playwright/test";
import { drag, lift, message, newPage, signUp, startChat, uniqueName } from "./helpers";

const left = async (el: Locator) => Math.round((await el.boundingBox())!.x);
const newGroup = async (a: Page, name: string) => {
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: "Skip" }).click();
  await a.getByLabel("Group name").fill(name);
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await expect(a.locator(".chat-header", { hasText: name })).toBeVisible({ timeout: 15_000 });
  await a.locator(".back-btn").first().click();
  await expect(a.locator(".screen")).toHaveCount(0);
};

test("a finger moves between folders, and past the last one between sections", async ({ browser }) => {
  const a = await newPage(browser);
  await a.addInitScript(() => document.addEventListener("DOMContentLoaded", () => (document.documentElement.dataset.platform = "ios")));
  const shot = async (n: string) => process.env.SHOTS && (await a.screenshot({ path: `${process.env.SHOTS}/${n}.png` }));
  await signUp(a, uniqueName("yara"));
  for (const name of ["First", "Second"]) await newGroup(a, name);
  // A folder with one of the two.
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Settings/ }).click();
  await a.getByRole("button", { name: /Chat folders|Folders/ }).click();
  await a.getByRole("button", { name: "Create a folder" }).click();
  const dialog = a.locator(".modal-host");
  await dialog.getByRole("textbox").first().fill("Mine");
  await dialog.getByText("Specific chats").first().click();
  await dialog.locator(".dialog-list .row", { hasText: "Second" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await a.locator(".screen").getByRole("button", { name: "Back" }).last().click();
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Chats/ }).click();
  await expect(a.getByRole("tab", { name: "Mine" })).toBeVisible();

  const section = (name: string) => expect(a.locator(".tab-bar [aria-current]")).toContainText(name);
  const folder = (name: string) => expect(a.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
  const chats = a.locator(".chat-list-pane");
  const here = a.locator(".tab-page:not([data-away])");
  const all = a.locator('.chat-list[aria-label="All"]');
  const mine = a.locator('.chat-list[aria-label="Mine"]');
  await folder("All");
  // Two pages in the same place, even for one frame, are a flash on the screen.
  await a.evaluate(() => {
    const seen = Object.assign(window, { flashes: [] as string[] }).flashes;
    new MutationObserver(() => {
      for (const pager of document.querySelectorAll(".swipe-pages")) {
        const xs = [...pager.children].filter((c) => getComputedStyle(c).visibility !== "hidden").map((c) => Math.round(c.getBoundingClientRect().x));
        if (xs.length > 1 && Math.abs(xs[0]! - xs[1]!) < 380) seen.push(xs.join());
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["style", "data-beside", "data-away"] });
  });

  // Both pages follow the finger, and so does the mark behind the tabs.
  const row = all.locator(".chat-row:visible", { hasText: "First" });
  const mark = a.locator(".folder-tabs .tab-mark");
  const before = await left(mark);
  await drag(row, 300, 60, { hold: true });
  await expect.poll(() => left(all)).toBeLessThan(-120);
  expect(await left(mine)).toBe((await left(all)) + 393);
  await expect(mine.locator(".chat-row")).toHaveCount(1);
  expect(await left(mark)).toBeGreaterThan(before + 10);
  await shot("swipe");
  await lift(row);
  await folder("Mine");
  await expect.poll(() => left(mine)).toBe(0);
  await expect(all).not.toBeVisible();
  await section("Chats");
  await expect(a.locator(".screen")).toHaveCount(0);

  // The last folder: the whole section moves on. Back again, and it's still that folder.
  await drag(mine, 300, 120);
  await section("Inbox");
  await expect(here.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await expect.poll(() => left(here)).toBe(0);
  // The inbox has three pages of its own, then come the settings.
  await drag(here.locator(".thread-list").first(), 300, 120);
  await expect(here.getByRole("tab", { name: "Recent" })).toHaveAttribute("aria-selected", "true");
  await section("Inbox");
  await a.waitForTimeout(600);
  await drag(here.locator(".thread-list").last(), 300, 120);
  await expect(here.getByRole("tab", { name: "Mentions" })).toHaveAttribute("aria-selected", "true");
  await section("Inbox");
  await a.waitForTimeout(600);
  await drag(here, 300, 120);
  await section("Settings");
  await a.waitForTimeout(600);
  await drag(here, 300, 120); // Nothing comes after it.
  await section("Settings");
  expect(await left(here)).toBe(0);
  await drag(here, 100, 280);
  await section("Inbox");
  await a.waitForTimeout(600);
  await drag(here.locator(".thread-list").last(), 100, 280);
  await expect(here.getByRole("tab", { name: "Recent" })).toHaveAttribute("aria-selected", "true");
  await a.waitForTimeout(600);
  await drag(here.locator(".thread-list").nth(1), 100, 280);
  await expect(here.getByRole("tab", { name: "Unread" })).toHaveAttribute("aria-selected", "true");
  await a.waitForTimeout(600);
  await drag(here.locator(".thread-list").first(), 100, 280);
  await section("Chats");
  await folder("Mine");
  await a.waitForTimeout(600);

  // A finger that turns back, stops too early or goes down changes nothing.
  await drag(mine, 300, 200, { hold: true });
  await a.waitForTimeout(200);
  await lift(mine);
  await expect.poll(() => left(mine)).toBe(0);
  await folder("Mine");
  await drag(mine, 300, 280, { dy: 120 });
  await folder("Mine");

  // From the edge, the row shows its buttons, and the folder stays.
  await drag(mine.locator(".chat-row"), 380, 220);
  await expect(mine.getByRole("button", { name: "Archive" })).toBeVisible();
  await folder("Mine");
  await section("Chats");
  await mine.getByRole("button", { name: "Archive" }).click();
  await expect(a.locator(".swipe-row[data-side]")).toHaveCount(0);
  await drag(mine, 100, 280);
  await folder("All");

  // A row of folders wider than the screen scrolls by itself. It once took the whole screen with it, and left an empty strip.
  await a.addStyleTag({ content: ".folder-tabs button { padding-inline: 110px !important; }" });
  await a.waitForTimeout(400);
  await drag(all, 300, 120);
  await folder("Mine");
  await a.waitForTimeout(600);
  expect(await left(here)).toBe(0);
  expect(await a.locator(".folder-tabs").evaluate((el) => el.scrollLeft)).toBeGreaterThan(50);

  // Two quick swipes: the second one touches the page that's leaving, but means the inbox, which has a second half.
  await drag(mine, 300, 120);
  await section("Inbox");
  await drag(a.locator(".swipe-shield").last(), 300, 120);
  await section("Inbox");
  await expect(here.getByRole("tab", { name: "Recent" })).toHaveAttribute("aria-selected", "true");

  // The mark in the bar follows a finger, and letting go opens what's under it.
  const bar = a.locator(".tab-bar");
  const lens = a.locator(".tab-lens");
  const [inbox, settings] = [bar.getByRole("button", { name: /Inbox/ }), bar.getByRole("button", { name: /Settings/ })];
  const middle = async (el: Locator) => (await el.boundingBox().then((b) => b!.x + b!.width / 2));
  await drag(inbox, await middle(inbox), await middle(settings), { hold: true });
  await section("Inbox");
  await expect(settings).toHaveAttribute("data-over", "");
  await a.waitForTimeout(600);
  expect(Math.abs((await middle(lens)) - (await middle(settings)))).toBeLessThan(3);
  await shot("lens");
  await lift(inbox);
  await section("Settings");
  await drag(settings, await middle(settings), await middle(inbox), { dy: -200 }); // Away from the bar it means nothing.
  await section("Settings");
  await bar.getByRole("button", { name: /Chats/ }).tap();
  await section("Chats");
  await a.waitForTimeout(600);
  expect(Math.abs((await middle(lens)) - (await middle(bar.getByRole("button", { name: /Chats/ }))))).toBeLessThan(3);
  await drag(mine, 100, 280);
  await folder("All");

  // The archive goes back to all chats, not to the calls.
  await all.getByRole("button", { name: /Archived chats/ }).click();
  await expect(chats.getByRole("heading", { name: "Archived chats" })).toBeVisible();
  await drag(a.locator('.chat-list[aria-label="Archived chats"]'), 100, 280);
  await expect(chats.getByRole("heading", { name: "Chats", exact: true })).toBeVisible();
  await folder("All");
  await section("Chats");
  await a.waitForTimeout(600);
  await drag(all, 100, 280);
  await section("Calls");
  await a.waitForTimeout(600);
  expect(await a.evaluate(() => (window as unknown as { flashes: string[] }).flashes)).toEqual([]);
});

test("the tabs of a profile move with a finger, and the first one goes back to the chat", async ({ browser }) => {
  const [aName, bName] = [uniqueName("nela"), uniqueName("omar")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await b.locator(".composer textarea").fill("Look at https://example.org/page");
  await b.getByRole("button", { name: "Send", exact: true }).click();
  await expect(message(a, "Look at")).toBeVisible({ timeout: 15_000 });
  await a.locator(".chat-peer").click();
  const shared = a.locator(".shared");
  await expect(shared).toBeVisible();
  const tab = (name: string) => expect(shared.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
  const pages = shared.locator(".swipe-pages");
  await tab("Media");
  await drag(pages, 300, 120);
  await tab("Files");
  await a.waitForTimeout(600);
  await drag(pages, 300, 60, { hold: true });
  if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/shared.png` });
  await expect(shared.getByText("example.org", { exact: true })).toBeVisible();
  await lift(pages);
  await tab("Links");
  await a.waitForTimeout(600);
  for (const name of ["Files", "Media"]) {
    await drag(pages, 100, 280);
    await tab(name);
    await a.waitForTimeout(600);
  }
  const screens = await a.locator(".screen").count();
  await drag(pages, 100, 330);
  await expect(a.locator(".screen")).toHaveCount(screens - 1);

  // Emoji, stickers and GIFs next to the text field, which keeps the chat where it is.
  await a.getByRole("button", { name: "Emoji, stickers and GIFs" }).click();
  await drag(a.locator(".expression-panel .emoji-scroll"), 300, 120);
  await expect(a.locator(".panel-tabs").getByRole("tab", { name: "Stickers" })).toHaveAttribute("aria-selected", "true");
  await expect(a.locator(".screen")).toHaveCount(screens - 1);
});
