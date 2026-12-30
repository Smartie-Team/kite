import { expect, test, type Locator, type Page } from "@playwright/test";
import { message, newPage, send, signUp, uniqueName } from "./helpers";
import { World, type Person } from "./world";

/**
 * Running a group. Whether a button worked is asked of the server and of the people it was about: someone who was removed
 * can't write, someone made an admin can delete.
 */
const enc = encodeURIComponent;
interface Group { page: Page; world: World; id: string; ann: Person; bob: Person; pane: Locator; state: (type: string) => Promise<any>; may: (who: Person) => Promise<boolean>; back: () => Promise<void> }

async function start(page: Page, options: object = {}): Promise<Group> {
  const name = uniqueName("olga");
  await signUp(page, name);
  const world = await World.create("localhost:8008", name);
  const [ann, bob] = world.others as [Person, Person];
  const { room_id: id } = await world.call("POST", "/createRoom", world.me, { name: "Harbour", preset: "private_chat", invite: [ann.id], ...options });
  await world.call("POST", `/rooms/${enc(id)}/join`, ann, {});
  await page.locator(`.chat-row[data-id="${id}"]`).click();
  await page.locator(".chat-header").getByText("Harbour").click();
  const pane = page.locator(".info-pane");
  await expect(pane.getByRole("heading", { name: "Group info" })).toBeVisible();
  return {
    page, world, id, ann, bob, pane,
    state: (type) => world.call("GET", `/rooms/${enc(id)}/state/${type}`, world.me),
    may: (who) => world.call("PUT", `/rooms/${enc(id)}/send/m.room.message/${uniqueName("t")}`, who, { msgtype: "m.text", body: "Am I still here?" }).then(() => true, () => false),
    back: () => pane.getByRole("button", { name: "Back" }).last().click(),
  };
}
const row = (pane: Locator, title: string | RegExp) => pane.locator(".row", { hasText: title }).first();

test("someone is invited, made an admin, banned and let back in", async ({ browser }) => {
  const { page, world, id, ann, bob, pane, state, may, back } = await start(await newPage(browser));
  await pane.getByRole("button", { name: "Add", exact: true }).click();
  await row(pane, "Add people").click();
  await page.locator(".dialog input").first().fill(bob.id);
  await page.locator(".dialog .row", { hasText: bob.name }).first().click();
  await page.locator(".dialog").getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator(".dialog")).toHaveCount(0);
  await expect(pane.locator(".section", { hasText: "Waiting for an answer" })).toContainText(bob.name);
  expect((await state(`m.room.member/${enc(bob.id)}`)).membership).toBe("invite");
  await world.call("POST", `/rooms/${enc(id)}/join`, bob, {});
  await expect(pane.getByText("Waiting for an answer")).toHaveCount(0, { timeout: 15_000 });
  await back();

  // An admin may delete what others wrote, a member may not.
  const { event_id: mine } = await world.call("PUT", `/rooms/${enc(id)}/send/m.room.message/m1`, world.me, { msgtype: "m.text", body: "A mistake" });
  const remove = () => world.call("PUT", `/rooms/${enc(id)}/redact/${enc(mine)}/${uniqueName("r")}`, bob, {}).then(() => true, () => false);
  expect(await remove()).toBe(false);
  await row(pane, bob.name).click();
  await pane.getByRole("switch", { name: "Admin" }).click();
  await expect(pane.getByRole("switch", { name: "Admin" })).toBeChecked({ timeout: 15_000 });
  await expect.poll(async () => (await state("m.room.power_levels")).users?.[bob.id]).toBe(50);
  expect(await remove()).toBe(true);
  await expect(message(page, "A mistake")).toHaveCount(0, { timeout: 15_000 });
  await pane.getByRole("switch", { name: "Admin" }).click();
  await expect.poll(async () => (await state("m.room.power_levels")).users?.[bob.id] ?? 0).toBe(0);
  await row(pane, /^Ban$/).click();
  await page.locator(".dialog input").fill("Spam");
  await page.locator(".dialog").getByRole("button", { name: "Ban" }).click();
  await expect.poll(async () => (await state(`m.room.member/${enc(bob.id)}`)).membership).toBe("ban");
  expect((await state(`m.room.member/${enc(bob.id)}`)).reason).toBe("Spam");
  expect(await may(bob)).toBe(false);
  expect(await may(ann)).toBe(true);
  await expect(row(pane, bob.name)).toHaveCount(0, { timeout: 15_000 });
  await pane.getByRole("button", { name: "Edit" }).click();
  await row(pane, "Banned").click();
  await expect(row(pane, bob.name)).toContainText("Spam");
  await row(pane, bob.name).getByRole("button", { name: "Unban" }).click();
  await expect.poll(async () => (await state(`m.room.member/${enc(bob.id)}`)).membership).toBe("leave");
});

test("the name, the permissions and who may join change for everyone", async ({ browser }) => {
  const { page, world, id, ann, bob, pane, state, may, back } = await start(await newPage(browser));
  await pane.getByRole("button", { name: "Edit" }).click();
  await pane.getByLabel("Name").fill("Old harbour");
  await pane.getByLabel("Description").fill("Boats and nothing else");
  await pane.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(`.chat-row[data-id="${id}"]`)).toContainText("Old harbour", { timeout: 15_000 });
  await expect(pane.getByText("Boats and nothing else")).toBeVisible();
  expect((await state("m.room.name")).name).toBe("Old harbour");

  await pane.getByRole("button", { name: "Edit" }).click();
  await row(pane, "Permissions").click();
  const before = await state("m.room.power_levels");
  expect(await may(ann)).toBe(true);
  await row(pane, "Send messages").click();
  await page.getByRole("menuitem", { name: "Admins" }).or(page.getByRole("menuitemcheckbox", { name: "Admins" })).click();
  await expect(row(pane, "Send messages")).toContainText("Admins", { timeout: 15_000 });
  expect(await may(ann)).toBe(false);
  // Only what was changed is different. Losing someone's rights here can't be undone.
  expect(await state("m.room.power_levels")).toEqual({ ...before, events_default: 50, events: before.events ?? {} });
  await back();

  // Nobody without an invitation gets in, until the group is open to anyone.
  const join = (who: Person) => world.call("POST", `/rooms/${enc(id)}/join`, who, {}).then(() => true, () => false);
  expect(await join(bob)).toBe(false);
  await row(pane, "Who can join").click();
  await page.getByRole("menuitem", { name: "Anyone", exact: true }).or(page.getByRole("menuitemcheckbox", { name: "Anyone", exact: true })).click();
  await expect(row(pane, "Public link")).toBeVisible({ timeout: 15_000 });
  const link = uniqueName("harbour");
  await row(pane, "Public link").click();
  await page.locator(".dialog").getByLabel("Link name").fill(link);
  await page.locator(".dialog").getByRole("button", { name: "Save" }).click();
  await expect(row(pane, "Public link")).toContainText(`#${link}:localhost`, { timeout: 15_000 });
  const { room_id } = await world.call("GET", `/directory/room/${enc(`#${link}:localhost`)}`, bob);
  expect(room_id).toBe(id);
  expect(await join(bob)).toBe(true);
});

test("a request to join is accepted, and another declined", async ({ browser }) => {
  const { world, id, ann, bob, pane, state, may } = await start(await newPage(browser), {
    room_version: "10", initial_state: [{ type: "m.room.join_rules", state_key: "", content: { join_rule: "knock" } }],
  });
  await world.call("POST", `/rooms/${enc(id)}/leave`, ann, {});
  await world.call("POST", `/knock/${enc(id)}`, bob, { reason: "I have a boat" });
  await world.call("POST", `/knock/${enc(id)}`, ann, {});
  await row(pane, "Requests to join").click({ timeout: 15_000 });
  await expect(row(pane, "I have a boat")).toBeVisible();
  await row(pane, "I have a boat").getByRole("button", { name: "Accept" }).click();
  await expect.poll(async () => (await state(`m.room.member/${enc(bob.id)}`)).membership).toBe("invite");
  await world.call("POST", `/rooms/${enc(id)}/join`, bob, {});
  expect(await may(bob)).toBe(true);
  await pane.locator(".row", { hasText: ann.name }).getByRole("button", { name: "Decline" }).click();
  await expect.poll(async () => (await state(`m.room.member/${enc(ann.id)}`)).membership).toBe("leave");
  await expect(pane.getByText("Requests to join")).toHaveCount(0, { timeout: 15_000 });
});

test("a blocked person's messages are gone everywhere, and back when unblocked", async ({ browser }) => {
  const { page, world, id, ann, bob, pane } = await start(await newPage(browser), { invite: [] , preset: "public_chat" });
  await world.call("POST", `/rooms/${enc(id)}/join`, bob, {});
  const say = (who: Person, body: string) => world.call("PUT", `/rooms/${enc(id)}/send/m.room.message/${uniqueName("m")}`, who, { msgtype: "m.text", body });
  await say(bob, "Buy my watches");
  await say(ann, "No thanks");
  const { chunk } = await world.call("GET", `/rooms/${enc(id)}/messages?dir=b&limit=5`, ann);
  const offer = chunk.find((e: { sender: string }) => e.sender === bob.id).event_id;
  await world.call("PUT", `/rooms/${enc(id)}/send/m.room.message/${uniqueName("m")}`, ann, { msgtype: "m.text", body: "How much?", "m.relates_to": { "m.in_reply_to": { event_id: offer } } });
  await expect(message(page, "No thanks")).toBeVisible({ timeout: 15_000 });
  await expect(message(page, "Buy my watches")).toBeVisible();
  await row(pane, bob.name).click();
  await pane.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Block" }).click();
  await page.getByRole("dialog").or(page.getByRole("alertdialog")).getByRole("button", { name: "Block" }).click();
  await expect(message(page, "Buy my watches")).toHaveCount(0, { timeout: 15_000 });
  await expect(message(page, "How much?")).toContainText("From someone you blocked");
  await expect(message(page, "How much?")).not.toContainText(bob.name);
  await say(bob, "Really cheap");
  await say(ann, "Quiet at last");
  await expect(message(page, "Quiet at last")).toBeVisible({ timeout: 15_000 });
  await expect(message(page, "Really cheap")).toHaveCount(0);
  await page.reload();
  await page.locator(`.chat-row[data-id="${id}"]`).click();
  await expect(message(page, "Quiet at last")).toBeVisible({ timeout: 20_000 });
  await expect(message(page, "Really cheap")).toHaveCount(0);
  await expect(message(page, "Buy my watches")).toHaveCount(0);
  await expect(page.locator(`.chat-row[data-id="${id}"]`)).toContainText("Quiet at last");
  // Kite itself goes on as before.
  await send(page, "Peace");
  await expect(message(page, "Peace").locator(".checks.sending")).toHaveCount(0, { timeout: 15_000 });
  await page.getByRole("button", { name: "Settings" }).first().click();
  await page.locator(".row", { hasText: "Privacy" }).first().click();
  await page.locator(".row", { hasText: "Blocked people" }).click();
  await page.getByRole("button", { name: "Unblock" }).click();
  await expect(page.getByRole("button", { name: "Unblock" })).toHaveCount(0, { timeout: 15_000 });
  await page.getByRole("button", { name: "Chats" }).first().click();
  if (!(await page.locator(".composer").isVisible())) await page.locator(`.chat-row[data-id="${id}"]`).click();
  await say(bob, "I'm sorry");
  await expect(message(page, "I'm sorry")).toBeVisible({ timeout: 15_000 });
  await expect(message(page, "Buy my watches")).toBeVisible();
});
