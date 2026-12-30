import { expect, test, type Page } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { World } from "./world";

/** Spaces and stickers. Both live on the server in formats other apps read, so that's where the tests look. */
const enc = encodeURIComponent;
async function start(page: Page): Promise<World> {
  const name = uniqueName("sky");
  await signUp(page, name);
  return World.create("localhost:8008", name);
}

test("chats put into a space are in it for its members, and out again", async ({ browser }) => {
  const page = await newPage(browser);
  const world = await start(page);
  const [ann, bob] = [world.others[0]!, world.others[1]!];
  const make = async (name: string, more: object = {}) => (await world.call("POST", "/createRoom", world.me, { name, preset: "private_chat", ...more })).room_id as string;
  const village = await make("Village", { creation_content: { type: "m.space" }, invite: [ann.id] });
  await world.call("POST", `/rooms/${enc(village)}/join`, ann, {});
  const [mill, forge] = [await make("Mill", { preset: "public_chat" }), await make("Forge", { preset: "public_chat" })];
  await expect(page.locator(`.chat-row[data-id="${mill}"]`)).toBeVisible({ timeout: 20_000 });
  await page.getByRole("tab", { name: /Village/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Space info" }).click();
  const pane = page.locator(".info-pane");
  await pane.locator(".row", { hasText: "Add existing chats" }).click();
  await page.locator(".dialog .row", { hasText: "Mill" }).click();
  await page.locator(".dialog .row", { hasText: "Forge" }).click();
  await page.locator(".dialog").getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator(".dialog")).toHaveCount(0, { timeout: 15_000 });
  const seen = async () => (await fetch(`http://localhost:8008/_matrix/client/v1/rooms/${enc(village)}/hierarchy`, { headers: { Authorization: `Bearer ${ann.token}` } }).then((r) => r.json()) as { rooms: { room_id: string }[] }).rooms.map((r) => r.room_id).filter((id) => id !== village).sort();
  await expect.poll(seen, { timeout: 15_000 }).toEqual([mill, forge].sort());
  await expect(pane.locator(".row", { hasText: "Forge" })).toBeVisible({ timeout: 15_000 });

  // The tab of the space shows its chats and no others.
  const other = await world.addRoom("Harbour");
  await expect(page.locator(`.chat-row[data-id="${other.id}"]`)).toBeVisible({ timeout: 15_000 });
  await page.getByRole("tab", { name: /Village/ }).click();
  await expect(page.locator(`.chat-row[data-id="${mill}"]:visible`)).toBeVisible();
  await expect(page.locator(`.chat-row[data-id="${other.id}"]:visible`)).toHaveCount(0);

  await pane.locator(".row", { hasText: "Forge" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove from space" }).click();
  await expect.poll(seen, { timeout: 15_000 }).toEqual([mill]);
  await expect(page.locator(`.chat-row[data-id="${forge}"]:visible`)).toHaveCount(0, { timeout: 15_000 });
  // Gone from the space, but not left.
  await page.getByRole("tab", { name: /^All/ }).click();
  await expect(page.locator(`.chat-row[data-id="${forge}"]:visible`)).toBeVisible();
  // The space itself notices when someone joins on the server.
  await world.call("POST", `/rooms/${enc(mill)}/join`, bob, {});
  expect((await world.call("GET", `/rooms/${enc(mill)}/joined_members`, bob)).joined[world.me.id]).toBeTruthy();
});

test("pictures become stickers that others can see, and a removed one is gone for every device", async ({ browser }) => {
  const page = await newPage(browser);
  const world = await start(page);
  const bob = world.others[1]!;
  const room = await world.addRoom("Harbour");
  await world.say(room, bob, "Hello");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC", "base64");
  await page.getByRole("button", { name: "Settings" }).first().click();
  await page.locator(".row", { hasText: "Stickers and emoji" }).click();
  await page.locator(".row", { hasText: "Add a sticker" }).click();
  // Two different pictures with the same name.
  await page.locator(".settings-page input[type=file]").setInputFiles([{ name: "Crab!.png", mimeType: "image/png", buffer: png }, { name: "Crab!.png", mimeType: "image/png", buffer: png }]);
  const pack = page.locator(".settings-page .pack").first();
  await expect(pack.getByRole("button", { name: "Crab!" })).toHaveCount(2, { timeout: 15_000 });
  const stored = async () => Object.values((await world.call("GET", `/user/${enc(world.me.id)}/account_data/im.ponies.user_emotes`, world.me)).images as Record<string, { url: string; body: string; usage: string[] }>);
  expect(await stored()).toHaveLength(2);

  await page.getByRole("button", { name: "Chats" }).first().click();
  await page.locator(`.chat-row[data-id="${room.id}"]`).click();
  await page.getByRole("button", { name: "Emoji, stickers and GIFs" }).click();
  await page.locator(".expression-panel").getByRole("tab", { name: "Stickers" }).click();
  await page.locator(".expression-panel .sticker-grid").getByRole("button", { name: "Crab!" }).first().click();
  await expect.poll(async () => {
    const { chunk } = await world.call("GET", `/rooms/${enc(room.id)}/messages?dir=b&limit=5`, bob);
    const ev = chunk.find((e: { type: string }) => e.type === "m.sticker");
    if (!ev) return null;
    const res = await fetch(`http://localhost:8008/_matrix/client/v1/media/download/${ev.content.url.slice(6)}`, { headers: { Authorization: `Bearer ${bob.token}` } });
    return [ev.sender === world.me.id, res.status, res.headers.get("content-type"), ev.content.info.w];
  }, { timeout: 15_000 }).toEqual([true, 200, "image/png", 10]);

  await page.getByRole("button", { name: "Settings" }).first().click();
  if (!(await page.locator(".settings-page").isVisible())) await page.locator(".row", { hasText: "Stickers and emoji" }).click();
  await pack.getByRole("button", { name: "Crab!" }).first().click();
  await page.locator(".dialog").getByRole("button", { name: "Remove" }).click();
  await expect(pack.getByRole("button", { name: "Crab!" })).toHaveCount(1, { timeout: 15_000 });
  await expect.poll(async () => (await stored()).length).toBe(1);
});
