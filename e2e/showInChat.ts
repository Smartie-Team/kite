import { expect, test, type Browser, type Page } from "@playwright/test";
import { hold, newPage, signUp, uniqueName } from "./helpers";
import { World, type Person, type Room } from "./world";

/** Each way from a thread to the message it began with. */
export const WAYS = ["the title of the thread", "the menu of the thread", "the menu in the inbox"] as const;
export type Way = (typeof WAYS)[number];
export interface Start { page: Page; world: World; room: Room; ann: Person; bob: Person; phone: boolean }

export async function start(browser: Browser, phone: boolean): Promise<Start> {
  const page = await newPage(browser);
  page.setDefaultTimeout(20_000);
  const name = uniqueName("sol");
  await signUp(page, name);
  const world = await World.create("localhost:8008", name);
  const room = await world.addRoom("Harbour");
  const [ann, bob] = world.others as [Person, Person];
  return { page, world, room, ann, bob, phone };
}

const section = (page: Page, name: RegExp) => page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name }).click();
// The first one is for the chat itself.
const threadRow = (page: Page) => page.locator(".thread-row:visible", { hasNotText: "In the chat" }).first();
export async function showInChat({ page, phone }: Start, way: Way): Promise<void> {
  await section(page, /Inbox/);
  await expect(threadRow(page)).toBeVisible({ timeout: 20_000 });
  if (way === "the menu in the inbox") {
    if (phone) await hold(threadRow(page), 600);
    else await threadRow(page).click({ button: "right" });
    return page.getByRole("menuitem", { name: "Show in chat" }).click();
  }
  await threadRow(page).click();
  if (way === "the title of the thread") return page.getByRole("button", { name: "Show in chat" }).last().click();
  await page.getByRole("button", { name: "Thread options" }).last().click();
  await page.getByRole("menuitem", { name: "Show in chat" }).click();
}
/** The chat is what's shown, with this message in it, and it stays there. */
export async function leadsTo({ page, room }: Start, id: string): Promise<void> {
  const target = page.locator(`.chat .message[data-id="${id}"]`).last();
  await expect(target).toBeInViewport({ timeout: 20_000, ratio: 0.9 });
  // Only a thread has this button.
  await expect(page.getByRole("button", { name: "Show in chat" })).toHaveCount(0);
  await page.waitForTimeout(1500);
  await expect(target).toBeInViewport({ ratio: 0.9 });
  await expect(page.locator(".chat-peer b").last()).toHaveText(room.name);
}

/** The same on a phone and on a computer. */
export function testsFor(phone: boolean): void {
  for (const way of WAYS) {
    test(`${way} leads to the message it began with, also far up`, async ({ browser }) => {
      test.setTimeout(120_000);
      const s = await start(browser, phone);
      const { world, room, ann, bob, page } = s;
      const root = await world.say(room, ann, "Who brings bread?");
      for (let i = 1; i <= 90; i++) await world.say(room, i % 2 ? ann : bob, `Line ${i}`);
      await world.say(room, bob, "I do", { thread: root });
      await showInChat(s, way);
      await leadsTo(s, root);
      // What came after it hasn't been read by that.
      if (phone) await page.getByRole("button", { name: "Back", exact: true }).last().click();
      await section(page, /Chats/);
      const row = page.locator(`.chat-row[data-id="${room.id}"]:visible`).first();
      const unread = async () => Number(await row.locator(".badge:not(.thread-badge)").innerText({ timeout: 500 }).catch(() => 0));
      await expect.poll(unread, { timeout: 20_000 }).toBeGreaterThan(60);
      // Once more, now that the chat is known, and from its end.
      await world.readElsewhere(room, { id: (await world.said(room)).findLast((m) => !m.thread)!.id, thread: null });
      await expect.poll(unread, { timeout: 20_000 }).toBe(0);
      if (phone) await row.click();
      else await page.getByRole("button", { name: "Go to newest messages" }).click();
      await expect(page.locator(".chat .message", { hasText: "Line 90" })).toBeInViewport({ timeout: 20_000 });
      if (phone) await page.getByRole("button", { name: "Back", exact: true }).last().click();
      await world.say(room, bob, "And butter", { thread: root });
      await showInChat(s, way);
      await leadsTo(s, root);
    });
  }

  test("from a chat with its thread open the title leads to the message, each time", async ({ browser }) => {
    const s = await start(browser, phone);
    const { world, room, ann, bob, page } = s;
    const root = await world.say(room, ann, "Who brings bread?");
    await world.say(room, bob, "I do", { thread: root });
    for (let i = 1; i <= 30; i++) await world.say(room, i % 2 ? ann : bob, `Line ${i}`);
    await page.locator(`.chat-row[data-id="${room.id}"]`).click();
    const message = page.locator(`.chat .message[data-id="${root}"]`).first();
    for (let i = 0; i < 3; i++) {
      await message.scrollIntoViewIfNeeded({ timeout: 20_000 });
      await message.locator(".comments").click();
      await expect(page.locator(".message", { hasText: "I do" }).last()).toBeInViewport({ timeout: 15_000 });
      if (!phone) await page.locator(".chat").first().getByRole("log").evaluate((el) => el.scrollTo(0, 0));
      await page.getByRole("button", { name: "Show in chat" }).last().click();
      await leadsTo(s, root);
    }
  });

  test("a chat nobody has opened yet begins at the first new message, and the rest stays unread", async ({ browser }) => {
    test.setTimeout(120_000);
    const { world, room, ann, bob, page } = await start(browser, phone);
    const row = page.locator(`.chat-row[data-id="${room.id}"]:visible`).first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    // So many while this device was away that it only gets the last few, and not where it joined.
    await page.context().setOffline(true);
    await world.say(room, ann, "Welcome aboard");
    for (let i = 1; i <= 90; i++) await world.say(room, i % 2 ? ann : bob, `Line ${i}`);
    await page.context().setOffline(false);
    // Synapse sometimes counts the invitation as well.
    await expect(row.locator(".badge")).toHaveText(/^9[12]$/, { timeout: 20_000 });
    await row.click();
    await expect(page.locator(".chat .message", { hasText: "Welcome aboard" })).toBeInViewport({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    await expect(page.locator(".chat .message", { hasText: "Welcome aboard" })).toBeInViewport();
    if (phone) await page.getByRole("button", { name: "Back", exact: true }).last().click();
    expect(Number(await row.locator(".badge").innerText())).toBeGreaterThan(60);
  });

  test("the message is where it leads, also right after going to the newest one", async ({ browser }) => {
    test.setTimeout(120_000);
    const s = await start(browser, phone);
    const { world, room, ann, bob, page } = s;
    const root = await world.say(room, ann, "Who brings bread?");
    await world.say(room, bob, "I do", { thread: root });
    for (let i = 1; i <= 60; i++) await world.say(room, i % 2 ? ann : bob, `Line ${i}`);
    const answer = await world.say(room, bob, "Someone has to", { replyTo: root });
    await page.locator(`.chat-row[data-id="${room.id}"]:visible`).first().click();
    await expect(page.getByRole("button", { name: /^Go to newest messages/ })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(`.chat .message[data-id="${answer}"] .quote`)).toBeAttached({ timeout: 20_000 });
    // While the button still holds on to the end.
    await page.evaluate(async (id) => {
      document.querySelector<HTMLElement>('.to-bottom[aria-label^="Go to newest messages"]')!.click();
      await new Promise((r) => setTimeout(r, 300));
      document.querySelector<HTMLElement>(`.chat .message[data-id="${id}"] .quote`)!.click();
    }, answer);
    await leadsTo(s, root);
  });

  test("when that message was deleted, it leads to where it was", async ({ browser }) => {
    test.setTimeout(120_000);
    const s = await start(browser, phone);
    const { world, room, ann, bob } = s;
    for (let i = 1; i <= 5; i++) await world.say(room, bob, `Before ${i}`);
    const root = await world.say(room, ann, "Who brings bread?");
    const next = await world.say(room, bob, "What a day");
    for (let i = 1; i <= 90; i++) await world.say(room, i % 2 ? ann : bob, `Line ${i}`);
    await world.say(room, bob, "I do", { thread: root });
    await world.remove(room, (await world.said(room)).find((m) => m.id === root)!);
    await showInChat(s, "the title of the thread");
    await leadsTo(s, next);
  });
}
