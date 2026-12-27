import { expect, test, type Page } from "@playwright/test";
import { message, newPage, send, signUp, uniqueName, openMenuOf } from "./helpers";

async function createChannel(a: Page, name: string) {
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New channel" }).click();
  const start = a.getByRole("button", { name: "Create a channel" });
  await start.or(a.getByLabel("Channel name")).first().waitFor();
  if (await start.isVisible()) await start.click();
  await a.getByLabel("Channel name").fill(name);
  await a.locator(".row", { hasText: "Public" }).click();
  await a.getByRole("button", { name: "Next" }).click();
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await expect(a.locator(".chat-header", { hasText: name }).first()).toBeVisible({ timeout: 15_000 });
}
const inChat = (p: Page, text: string) => p.locator(".chat .message, .timeline .message", { hasText: text });
const menu = async (p: Page, text: string, item: string) => {
  await openMenuOf(p, text);
  await p.getByRole("menuitem", { name: item, exact: true }).click();
};

test("messages move into a new thread, and a thread moves to another chat with its replies", async ({ browser }) => {
  const a = await newPage(browser);
  await signUp(a, uniqueName("mia"));
  await createChannel(a, "Second home");
  await createChannel(a, "First home");
  const sheet = a.locator(".dialog, .sheet").last();
  await send(a, "Unrelated words");
  await send(a, "Topic to split");
  await send(a, "Its second part");
  await expect(message(a, "Its second part")).toBeVisible();
  await a.waitForTimeout(800);

  await test.step("two messages become a thread in the same chat", async () => {
    await menu(a, "Topic to split", "Select");
    await message(a, "Its second part").click();
    await expect(a.locator(".selection-bar")).toContainText("2 selected");
    await a.locator(".selection-bar").getByRole("button", { name: "Move" }).click();
    await sheet.locator(".row", { hasText: "First home" }).click();
    await sheet.locator(".row", { hasText: "A new thread" }).click();
    await sheet.getByRole("button", { name: "Move", exact: true }).click();
    const pane = a.locator(".info-pane");
    await expect(pane.locator(".message", { hasText: "Its second part" })).toContainText("Moved, written by you", { timeout: 20_000 });
    await expect(pane.locator(".message", { hasText: "Topic to split" })).toBeVisible();
    await pane.getByRole("button", { name: "Thread options" }).click();
    await a.getByRole("menuitem", { name: "Name thread" }).click();
    await a.getByRole("dialog").getByLabel("Name").fill("Split off");
    await a.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await pane.getByRole("button", { name: "Mark as done" }).click();
    await expect(pane.locator(".chat-peer")).toContainText("Split off");
    await pane.getByRole("button", { name: "Back" }).click();
    await expect(pane).toHaveCount(0);
    await expect(a.locator(".message", { hasText: "Its second part" })).toHaveCount(0);
    await expect(message(a, "was moved to")).toContainText("a thread");
  });

  await test.step("the thread goes to another chat", async () => {
    await menu(a, "Topic to split", "Move");
    await sheet.locator(".row", { hasText: "Second home" }).click();
    await sheet.locator(".row", { hasText: "The chat itself" }).click();
    await sheet.getByRole("button", { name: "Move", exact: true }).click();
    await expect(a.locator(".chat-header", { hasText: "Second home" }).first()).toBeVisible({ timeout: 20_000 });
    const root = message(a, "Topic to split");
    await expect(root).toContainText("Moved, written by you");
    await expect(root).toContainText(/1 (reply|comment)/);
    // The thread arrives with its name, and as done as it was.
    await expect(root.locator(".comments")).toContainText("Split off");
    await expect(root.getByRole("img", { name: "Done" })).toBeVisible();
    await root.locator(".comments").click();
    await expect(a.locator(".info-pane .message", { hasText: "Its second part" })).toBeVisible({ timeout: 15_000 });
  });

  await test.step("nothing is left behind but the notes", async () => {
    await a.locator(".chat-row", { hasText: "First home" }).click();
    await expect(message(a, "Unrelated words")).toBeVisible();
    await expect(inChat(a, "Topic to split")).toHaveCount(0);
    await expect(message(a, "2 messages were moved to")).toContainText("another chat");
  });
});

test("a moderator moves someone else's encrypted messages, and a busy server doesn't lose any", async ({ browser }) => {
  const [aName, bName] = [uniqueName("nora"), uniqueName("omar")];
  const [a, b] = [await newPage(browser, { serviceWorkers: "block" }), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.locator(".people-picker input").fill(`@${bName}:localhost`);
  await a.locator(".people-picker .row", { hasText: bName }).first().click();
  await a.getByRole("button", { name: "Next" }).click();
  await a.getByLabel("Group name").fill("Workshop");
  await a.getByRole("button", { name: "Create" }).click();
  await b.locator(".chat-row", { hasText: "Workshop" }).click({ timeout: 20_000 });
  await b.getByRole("button", { name: /^Join/ }).click();
  await expect(b.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await send(a, "Plan for Monday");
  await expect(message(b, "Plan for Monday")).toBeVisible({ timeout: 15_000 });
  await send(b, "Off topic one");
  await send(b, "Off topic two");
  await expect(message(a, "Off topic two")).toBeVisible({ timeout: 15_000 });

  // A member can move their own words, not those of others.
  await openMenuOf(b, "Plan for Monday");
  await expect(b.getByRole("menuitem", { name: "Forward" })).toBeVisible();
  await expect(b.getByRole("menuitem", { name: "Move" })).toHaveCount(0);
  await b.keyboard.press("Escape");

  const refused = new Set<string>();
  let sent = 0;
  await a.route(/\/(send|redact)\//, async (route) => {
    const what = /\/send\//.test(route.request().url()) ? "send" : "redact";
    if (!refused.has(what)) {
      refused.add(what);
      return route.fulfill({ status: 429, json: { errcode: "M_LIMIT_EXCEEDED", error: "Too Many Requests", retry_after_ms: 300 } });
    }
    sent++;
    return route.continue();
  });
  const sheet = a.locator(".dialog, .sheet").last();
  await menu(a, "Off topic one", "Select");
  await message(a, "Off topic two").click();
  await a.locator(".selection-bar").getByRole("button", { name: "Move" }).click();
  await sheet.locator(".row", { hasText: "Workshop" }).click();
  await sheet.locator(".row", { hasText: "A new thread" }).click();
  await sheet.getByRole("switch", { name: /Leave a note/ }).click();
  await sheet.getByRole("button", { name: "Move", exact: true }).click();
  await expect(a.locator(".info-pane .message", { hasText: "Off topic two" })).toContainText(`written by ${bName}`, { timeout: 20_000 });
  await expect(a.locator(".info-pane .message", { hasText: "Off topic two" })).toHaveCount(1);
  expect([...refused].sort()).toEqual(["redact", "send"]);
  expect(sent).toBe(2);
  await expect(b.locator(".message", { hasText: "Off topic two" })).toHaveCount(0, { timeout: 15_000 });
  await message(b, "Off topic one").locator(".comments").click({ timeout: 15_000 });
  await expect(b.locator(".info-pane .message", { hasText: "Off topic two" })).toContainText("written by you", { timeout: 15_000 });
});
