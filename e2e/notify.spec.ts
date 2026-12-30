import { expect, test, type Page } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { World, type Person } from "./world";

/** What someone is told about while Kite is in the background, for every switch in Settings > Notifications. */
interface Shown { title: string; body: string; silent?: boolean }
const shown = (page: Page): Promise<Shown[]> => page.evaluate(() => (window as unknown as { shown: Shown[] }).shown.splice(0));

async function watch(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const list: Shown[] = ((window as unknown as { shown: Shown[] }).shown = []);
    const show = (title: string, o: NotificationOptions = {}) => void list.push({ title, body: o.body ?? "" });
    class Fake { static permission = "granted"; static requestPermission = async () => "granted"; close() {} constructor(title: string, o?: NotificationOptions) { show(title, o); } }
    Object.defineProperty(window, "Notification", { value: Fake });
    ServiceWorkerRegistration.prototype.showNotification = async (title, o) => show(title, o);
    // Another window is in front.
    document.hasFocus = () => false;
  });
}

test("every switch in the notification settings does what it says", async ({ browser }) => {
  test.setTimeout(150_000);
  const page = await newPage(browser);
  await watch(page);
  const name = uniqueName("nora");
  await signUp(page, name);
  const world = await World.create("localhost:8008", name);
  const [ann, bob] = world.others as [Person, Person];
  const group = await world.addRoom("Harbour");
  const dm = await world.addRoom("", true);
  await expect(page.locator(".chat-row")).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator(`.chat-row[data-id="${group.id}"]`)).toBeVisible();

  /** Writes all of it, then something that always notifies, and returns the bodies shown before that one. */
  const told = async (write: () => Promise<unknown>): Promise<string[]> => {
    await shown(page);
    await write();
    await page.waitForTimeout(2500);
    return (await shown(page)).map((n) => n.body.replace(/^[^:]+: /, "")).sort();
  };
  const everything = async () => {
    await world.say(dm, ann, "Just you");
    await world.say(group, bob, "To all of you");
    await world.say(group, bob, "Look here", { mention: true });
    await world.say(group, bob, "Fresh herring today");
  };
  await page.getByRole("button", { name: "Settings" }).first().click();
  await page.locator(".row", { hasText: "Notifications" }).first().click();
  const flip = async (label: string) => {
    const s = page.getByRole("switch", { name: label });
    const was = await s.getAttribute("aria-checked");
    await s.click();
    await expect(s).toHaveAttribute("aria-checked", was === "true" ? "false" : "true", { timeout: 10_000 });
  };

  await expect.poll(() => told(everything), { timeout: 40_000 }).toEqual(["Fresh herring today", "Just you", "Look here", "To all of you"]);

  await flip("Groups and channels");
  expect(await told(everything)).toEqual(["Just you", "Look here"]);
  // The word is told about, although the group is quiet.
  await page.locator(".row", { hasText: "Add a keyword" }).click();
  await page.locator(".dialog input").fill("herring");
  await page.locator(".dialog").getByRole("button", { name: "Add" }).click();
  await expect(page.locator(".row", { hasText: "herring" })).toBeVisible({ timeout: 10_000 });
  expect(await told(everything)).toEqual(["Fresh herring today", "Just you", "Look here"]);
  await page.getByRole("button", { name: "Remove herring" }).click();
  await expect(page.locator(".row", { hasText: "herring" })).toHaveCount(0, { timeout: 10_000 });
  await flip("Private chats");
  expect(await told(everything)).toEqual(["Look here"]);
  await flip("Mentions and replies");
  expect(await told(everything)).toEqual([]);

  // They hold on this account's other devices, and after a restart.
  const rules = (await world.call("GET", "/pushrules/", world.me)).global;
  const rule = (kind: string, id: string) => rules[kind].find((r: { rule_id: string }) => r.rule_id === id);
  expect(rule("override", ".m.rule.is_user_mention").enabled).toBe(false);
  for (const id of [".m.rule.message", ".m.rule.encrypted", ".m.rule.room_one_to_one", ".m.rule.encrypted_room_one_to_one"]) expect(rule("underride", id).actions, id).not.toContain("notify");
  await page.reload();
  await page.getByRole("button", { name: "Settings" }).first().click();
  await page.locator(".row", { hasText: "Notifications" }).first().click();
  for (const label of ["Private chats", "Groups and channels", "Mentions and replies"]) await expect(page.getByRole("switch", { name: label })).toHaveAttribute("aria-checked", "false");
  for (const label of ["Private chats", "Groups and channels", "Mentions and replies"]) await flip(label);

  await flip("Message preview");
  await shown(page);
  await world.say(dm, ann, "The code is 4711");
  let hidden: Shown[] = [];
  await expect.poll(async () => (hidden = await shown(page)).length, { timeout: 15_000 }).toBe(1);
  expect(JSON.stringify(hidden)).not.toMatch(/4711/);
  expect(JSON.stringify(hidden)).not.toContain(ann.name);
  await flip("Show notifications");
  expect(await told(everything)).toEqual([]);
});

test("one's own messages, edits, reactions and what was read elsewhere don't notify", async ({ browser }) => {
  const page = await newPage(browser);
  await watch(page);
  const name = uniqueName("nora");
  await signUp(page, name);
  const world = await World.create("localhost:8008", name);
  const bob = world.others[1]!;
  const group = await world.addRoom("Harbour");
  await expect(page.locator(".chat-row")).toHaveCount(1, { timeout: 20_000 });
  const first = await world.say(group, bob, "Who has the key?");
  await expect.poll(async () => (await shown(page)).length, { timeout: 15_000 }).toBe(1);
  await world.say(group, world.me, "I do");
  const said = await world.said(group);
  await world.edit(group, said.find((m) => m.id === first)!, "Who has the big key?");
  await world.react(group, bob, said.at(-1)!, "👍");
  await page.waitForTimeout(3000);
  expect(await shown(page)).toEqual([]);
  // Nor does what came before a restart.
  await world.say(group, bob, "Thanks");
  await expect.poll(async () => (await shown(page)).length, { timeout: 15_000 }).toBe(1);
  await page.reload();
  await expect(page.locator(".chat-row")).toContainText("Thanks", { timeout: 20_000 });
  await page.waitForTimeout(3000);
  expect(await shown(page)).toEqual([]);
});
