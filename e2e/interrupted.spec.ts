import { expect, test, type Page } from "@playwright/test";
import { message, newPage, signUp, uniqueName } from "./helpers";
import { World, type Person, type Room } from "./world";

/** People don't wait for an app to finish. What counts is what they did last, and nothing may end up in the wrong place. */
async function start(page: Page, names: string[]): Promise<{ world: World; rooms: Room[]; ann: Person; bob: Person }> {
  const name = uniqueName("ivy");
  await signUp(page, name);
  const world = await World.create("localhost:8008", name);
  for (const n of names) await world.addRoom(n);
  const [ann, bob] = world.others as [Person, Person];
  for (const r of world.rooms) await world.say(r, ann, `Welcome to ${r.name}`);
  await expect(page.locator(".chat-row")).toHaveCount(names.length, { timeout: 20_000 });
  return { world, rooms: world.rooms, ann, bob };
}
const row = (page: Page, room: Room) => page.locator(`.chat-row[data-id="${room.id}"]`);
const box = (page: Page) => page.locator(".chat .composer textarea").first();
const slow = (page: Page, what: RegExp, ms: number) => page.route(what, async (r) => {
  await new Promise((f) => setTimeout(f, ms));
  await r.continue().catch(() => undefined);
});

test("whoever clicks through chats quickly ends in the last one, and writes there", async ({ browser }) => {
  const page = await newPage(browser);
  const { world, rooms, ann } = await start(page, ["Attic", "Bakery", "Cellar", "Dairy"]);
  await slow(page, /\/(messages|context|relations|members)\b/, 700);
  for (let round = 0; round < 3; round++) for (const r of rooms) await row(page, r).click({ noWaitAfter: true });
  const last = rooms.at(-1)!;
  await expect(page.locator(".chat-header").first()).toContainText(last.name);
  await expect(page.locator(".chat .message")).toHaveText([/Welcome to Dairy/], { timeout: 15_000 });
  await box(page).fill("Any milk?");
  await box(page).press("Enter");
  await expect.poll(async () => (await world.said(last)).map((m) => m.body), { timeout: 15_000 }).toContain("Any milk?");
  for (const r of rooms.slice(0, -1)) expect((await world.said(r)).map((m) => m.body), r.name).toEqual([`Welcome to ${r.name}`]);
  // News for a chat that was left show in the list, not in the one that's open.
  await world.say(rooms[0]!, ann, "Dust everywhere");
  await expect(row(page, rooms[0]!)).toContainText("Dust everywhere", { timeout: 15_000 });
  await expect(page.locator(".chat .message", { hasText: "Dust everywhere" })).toHaveCount(0);
});

test("a message goes to the chat it was written in, however slow the server and however fast someone leaves", async ({ browser }) => {
  const page = await newPage(browser);
  const { world, rooms } = await start(page, ["Attic", "Bakery"]);
  const [attic, bakery] = rooms as [Room, Room];
  await slow(page, /\/send\//, 1500);
  await row(page, attic).click();
  for (const text of ["First", "Second", "Third"]) {
    await box(page).fill(text);
    await box(page).press("Enter");
  }
  await row(page, bakery).click();
  await box(page).fill("Two loaves");
  await box(page).press("Enter");
  await box(page).fill("And a ro");
  await row(page, attic).click();
  await expect(box(page)).toHaveValue("");
  await expect.poll(async () => (await world.said(attic)).map((m) => m.body), { timeout: 30_000 }).toEqual(["Welcome to Attic", "First", "Second", "Third"]);
  await expect.poll(async () => (await world.said(bakery)).map((m) => m.body), { timeout: 30_000 }).toEqual(["Welcome to Bakery", "Two loaves"]);
  await expect(page.locator(".chat .message")).toHaveText([/Welcome/, /First/, /Second/, /Third/], { timeout: 15_000 });
  await expect(page.locator(".checks.sending")).toHaveCount(0, { timeout: 15_000 });
  // What wasn't finished waits where it was begun.
  await row(page, bakery).click();
  await expect(box(page)).toHaveValue("And a ro");
});

test("the last jump wins over the ones still on their way", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await newPage(browser);
  const { world, rooms, ann, bob } = await start(page, ["Attic"]);
  const attic = rooms[0]!;
  const marks: string[] = [];
  for (let i = 1; i <= 90; i++) {
    const id = await world.say(attic, i % 2 ? ann : bob, i % 30 === 5 ? `Marble ${i}` : `Line ${i}`);
    if (i % 30 === 5) marks.push(id);
  }
  await row(page, attic).click();
  await expect(message(page, "Line 90")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Search in chat" }).click();
  await page.getByPlaceholder("Search this chat").fill("marble");
  await expect(page.locator(".search-count")).toHaveText("1 of 3", { timeout: 20_000 });
  await slow(page, /\/(messages|context)\b/, 900);
  const [older, newer] = [page.getByRole("button", { name: "Older result" }), page.getByRole("button", { name: "Newer result" })];
  await older.click();
  await older.click();
  await newer.click();
  await expect(page.locator(".search-count")).toHaveText("2 of 3");
  await expect(page.locator(`.chat .message[data-id="${marks[1]}"]`)).toBeInViewport({ timeout: 20_000 });
  await page.waitForTimeout(2500);
  await expect(page.locator(`.chat .message[data-id="${marks[1]}"]`)).toBeInViewport();
  // And from there to the end, in the middle of another jump.
  await older.click();
  await page.keyboard.press("Escape");
  await page.locator(".chat .to-bottom[aria-label^='Go to newest']").last().click({ timeout: 15_000 });
  await expect(message(page, "Line 90")).toBeInViewport({ timeout: 20_000 });
  await page.waitForTimeout(2500);
  await expect(message(page, "Line 90")).toBeInViewport();
});

test("sending twice by accident sends once, and a reload in the middle neither loses nor repeats a message", async ({ browser }) => {
  const page = await newPage(browser);
  const { world, rooms } = await start(page, ["Attic"]);
  const attic = rooms[0]!;
  await row(page, attic).click();
  await slow(page, /\/send\//, 1200);
  await box(page).fill("Only once");
  await box(page).press("Enter");
  await box(page).press("Enter");
  await expect(message(page, "Only once")).toBeVisible();
  await page.reload();
  await page.unroute(/\/send\//);
  await row(page, attic).click({ timeout: 20_000 }).catch(() => undefined);
  await expect(page.locator(".chat .message", { hasText: "Only once" })).toHaveCount(1, { timeout: 20_000 });
  const times = async () => (await world.said(attic)).filter((m) => m.body === "Only once").length;
  await expect.poll(times, { timeout: 30_000 }).toBe(1);
  await page.waitForTimeout(3000);
  expect(await times()).toBe(1);
  await expect(page.locator(".chat .message", { hasText: "Only once" })).toHaveCount(1);
});
