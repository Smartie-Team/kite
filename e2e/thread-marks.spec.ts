import { expect, test, type Page } from "@playwright/test";
import { message, newPage, send, signIn, signUp, startChat, uniqueName, openMenuOf } from "./helpers";

const tab = (p: Page, name: RegExp) => p.getByRole("navigation", { name: "Sections" }).getByRole("button", { name }).click();
const pane = (p: Page) => p.locator(".info-pane");
const option = async (p: Page, name: string) => {
  await pane(p).getByRole("button", { name: "Thread options" }).click();
  await p.getByRole("menuitem", { name }).click();
};
const nameIt = async (p: Page, was: string, name: string) => {
  await option(p, was);
  await p.getByRole("dialog").getByLabel("Name").fill(name);
  await p.getByRole("dialog").getByRole("button", { name: "Save" }).click();
};

test("a thread gets a name, is done and open again, for everyone and in an encrypted chat", async ({ browser }) => {
  const [aName, bName] = [uniqueName("nina"), uniqueName("otto")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  const shot = async (n: string) => process.env.SHOTS && (await a.waitForTimeout(600), await a.screenshot({ path: `${process.env.SHOTS}/${n}.png` }));

  await send(b, "Who books the train?");
  await openMenuOf(a, "Who books");
  await a.getByRole("menuitem", { name: "Reply in thread" }).click();
  await send(a, "I can do it");
  await expect(b.locator(".comments")).toContainText("1 reply", { timeout: 15_000 });
  await b.locator(".comments").click();

  // What the server gets. Names must not be readable there, and must follow the proposal.
  const sent: { url: string; body: Record<string, any> }[] = [];
  b.on("request", (r) => r.method() === "PUT" && r.url().includes("/send/") && sent.push({ url: r.url(), body: r.postDataJSON() as Record<string, any> }));
  await nameIt(b, "Name thread", "Train to Lviv");
  await expect(pane(b).locator(".chat-peer")).toContainText("Train to Lviv");
  await expect(a.locator(".timeline .comments").first()).toContainText("Train to Lviv", { timeout: 15_000 });
  await expect(pane(a).locator(".chat-peer")).toContainText("Train to Lviv");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.url).toContain("/send/m.room.encrypted/");
  expect(sent[0]!.body["m.relates_to"]).toMatchObject({ rel_type: "moe.crafty.matrix.thread_name", event_id: expect.stringMatching(/^\$/) as unknown });
  expect(JSON.stringify(sent[0]!.body)).not.toContain("Lviv");

  // It's no message: nothing in the chat, nothing unread.
  await expect(a.locator(".undecryptable")).toHaveCount(0);
  await expect(a.locator(".chat-row .badge")).toHaveCount(0);

  await pane(a).getByRole("button", { name: "Mark as done" }).click();
  await expect(pane(a).locator(".chat-peer")).toContainText("Done by you");
  await expect(pane(b).locator(".chat-peer")).toContainText(`Done by ${aName}`, { timeout: 15_000 });
  await shot("m1");
  await tab(a, /Inbox/);
  await a.getByRole("tab", { name: "Recent" }).click();
  const row = a.locator(".pane .thread-row");
  // What's done is out of the way: behind a button at the end while its chat has nothing else, and under its chat otherwise.
  const more = a.getByRole("button", { name: "Show more", exact: true });
  await expect(row).toHaveText(["Show more chats"]);
  await row.click();
  await expect(row.first()).toContainText("Train to Lviv");
  await expect(row.first().getByRole("img", { name: "Done" })).toBeVisible();
  await row.last().click();
  await expect(row).toHaveText(["Show more chats"]);
  await pane(a).getByRole("button", { name: "Back" }).click();
  await expect(pane(a)).toHaveCount(0);
  await send(a, "And who books the bus?");
  await openMenuOf(a, "And who books the bus?");
  await a.getByRole("menuitem", { name: "Reply in thread" }).click();
  await send(a, "Nobody yet");
  await expect(row).toHaveText([/And who books the bus/, "Show more"]);
  // The next one has to be newer for the server as well.
  await expect(pane(a).locator(".message", { hasText: "Nobody yet" }).getByRole("img", { name: /^(Sent|Read)$/ })).toBeVisible({ timeout: 15_000 });
  // Something unread brings it back by itself, until it has been read.
  await send(b, "The train is paid for");
  await expect(row).toHaveText([/Train to Lviv/, /And who books the bus/], { timeout: 15_000 });
  await row.first().click();
  await expect(row).toHaveText([/And who books the bus/, "Show more"], { timeout: 15_000 });
  await more.click();
  await expect(row).toHaveText([/And who books the bus/, /Train to Lviv/, "Show less"]);
  const find = a.getByPlaceholder("Find a thread or chat");
  await find.fill("lviv");
  await expect(row).toContainText("Train to Lviv");
  await expect(row.getByRole("img", { name: "Done" })).toBeVisible();
  await shot("m2");

  // After a restart, and without the network.
  await a.waitForTimeout(1200);
  const names = /\/relations\/[^/]+\/(moe|m\.thread\.name|app)/;
  await a.route(names, (r) => r.abort());
  await a.reload();
  await tab(a, /Inbox/);
  await a.getByRole("tab", { name: "Recent" }).click({ timeout: 20_000 });
  await find.fill("lviv");
  await expect(row).toContainText("Train to Lviv", { timeout: 15_000 });
  const kept = await a.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("kite.threadMarks.")).map((k) => localStorage.getItem(k)!).join());
  expect(kept).toContain("$");
  expect(kept).not.toContain("Lviv");
  await a.unroute(names);

  // The other one opens it again and takes the name away.
  await pane(b).getByRole("button", { name: "Open again" }).click();
  await expect(row.getByRole("img", { name: "Done" })).toHaveCount(0, { timeout: 15_000 });
  await find.fill("");
  await nameIt(b, "Rename thread", "");
  await expect(row.first()).toContainText("Who books the train?", { timeout: 15_000 });
  await expect(row.first()).not.toContainText("Lviv");

  await row.first().click();
  await expect(pane(a).locator(".message", { hasText: "I can do it" })).toBeVisible({ timeout: 15_000 });
});

test("older names come from the server on a new device", async ({ browser }) => {
  const aName = uniqueName("vera");
  const a = await newPage(browser);
  await signUp(a, aName);
  const group = async (name: string) => {
    await a.getByRole("button", { name: /New message/ }).first().click();
    await a.locator(".row", { hasText: "New channel" }).click();
    const first = a.getByRole("button", { name: "Create a channel" });
    if (await first.isVisible().catch(() => false)) await first.click();
    await a.getByLabel("Channel name").fill(name);
    await a.locator(".row", { hasText: "Public" }).click();
    await a.getByRole("button", { name: "Next" }).click();
    await a.getByRole("button", { name: "Create", exact: true }).click();
    await expect(a.locator(".chat-header")).toContainText(name, { timeout: 15_000 });
  };
  await group("Plans");
  await send(a, "What about May?");
  await openMenuOf(a, "What about May");
  await a.getByRole("menuitem", { name: "Reply in thread" }).click();
  await send(a, "May is good");
  await expect(a.locator(".timeline .comments")).toContainText("1 reply");
  await nameIt(a, "Name thread", "Spring trip");
  await pane(a).getByRole("button", { name: "Mark as done" }).click();
  await expect(a.locator(".timeline .comments").first()).toContainText("Spring trip");
  await pane(a).getByRole("button", { name: "Back" }).click();
  for (let i = 0; i < 30; i++) await send(a, `Later ${i}`);
  await expect(message(a, "Later 29")).toBeVisible();
  await a.waitForTimeout(1500);

  const c = await newPage(browser);
  await signIn(c, aName);
  await expect(c.locator(".chat-row", { hasText: "Plans" })).toBeVisible({ timeout: 30_000 });
  await tab(c, /Inbox/);
  await c.getByRole("tab", { name: "Recent" }).click();
  await c.getByPlaceholder("Find a thread or chat").fill("spring");
  await expect(c.locator(".thread-row", { hasText: "Spring trip" })).toBeVisible({ timeout: 20_000 });
});

test("a deleted chat goes from the list on every device, and stays with the other person", async ({ browser }) => {
  const [aName, bName] = [uniqueName("hugo"), uniqueName("lena")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await send(a, "Keep this");
  await expect(message(b, "Keep this")).toBeVisible({ timeout: 15_000 });
  const phone = await newPage(browser);
  await signIn(phone, aName);
  const row = (p: Page) => p.locator(".chat-row", { hasText: bName });
  await expect(row(phone)).toBeVisible({ timeout: 30_000 });

  await row(a).click({ button: "right" });
  await a.getByRole("menuitem", { name: "Delete chat" }).click();
  await a.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row(a)).toHaveCount(0);
  await expect(row(phone)).toHaveCount(0, { timeout: 15_000 });
  await a.reload();
  await expect(a.getByText("No chats yet")).toBeVisible({ timeout: 20_000 });
  await expect(message(b, "Keep this")).toBeVisible();
  await expect(b.locator(".timeline").getByText(`${aName} left`)).toBeVisible({ timeout: 15_000 });
  // The chat keeps the name of who it was with.
  await expect(b.locator(".chat-row b").first()).toHaveText(aName);
  await expect(b.locator(".chat-header")).toContainText("left the chat");
});
