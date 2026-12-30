import { expect, test, type Page } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { World } from "./world";

/** What was said before someone came is history. It's there to read, but nothing of it is new. */
const enc = encodeURIComponent;
async function start(page: Page): Promise<{ world: World; id: string; root: string }> {
  const name = uniqueName("joan");
  await signUp(page, name);
  const world = await World.create("localhost:8008", name);
  const [ann, bob] = [world.others[0]!, world.others[1]!];
  const id = (await world.call("POST", "/createRoom", ann, { name: "Market", preset: "public_chat" })).room_id as string;
  await world.call("POST", `/rooms/${enc(id)}/join`, bob, {});
  const market = { id, name: "Market", direct: false, read: new Map(), gap: false } as unknown as Parameters<World["say"]>[0];
  const root = await world.say(market, ann, "Who sells apples?");
  for (const text of ["I do", "Me too", "Red ones"]) await world.say(market, bob, text, { thread: root });
  await page.waitForTimeout(1000);
  return { world, id, root };
}
async function nothingNew(page: Page, id: string): Promise<void> {
  const row = page.locator(`.chat-row[data-id="${id}"]`);
  await expect(row).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(3000);
  await expect(row.locator(".badge")).toHaveCount(0);
}

test("whoever joins a chat on another device finds nothing unread, and then only what came later", async ({ browser }) => {
  const page = await newPage(browser);
  const { world, id, root } = await start(page);
  await world.call("POST", `/rooms/${enc(id)}/join`, world.me, {});
  await nothingNew(page, id);
  await page.reload();
  await nothingNew(page, id);
  const market = { id, name: "Market" } as Parameters<World["say"]>[0];
  await world.say(market, world.others[1]!, "Green ones as well", { thread: root });
  const row = page.locator(`.chat-row[data-id="${id}"]`);
  await expect(row.locator(".thread-badge")).toHaveAttribute("aria-label", /^1 /, { timeout: 15_000 });
});

test("whoever leaves a chat and comes back finds nothing unread from the time between", async ({ browser }) => {
  const page = await newPage(browser);
  const { world, id, root } = await start(page);
  await world.call("POST", `/rooms/${enc(id)}/join`, world.me, {});
  await nothingNew(page, id);
  await world.call("POST", `/rooms/${enc(id)}/leave`, world.me, {});
  await expect(page.locator(`.chat-row[data-id="${id}"]`)).toHaveCount(0, { timeout: 15_000 });
  const market = { id, name: "Market" } as Parameters<World["say"]>[0];
  for (const text of ["Pears too", "And plums"]) await world.say(market, world.others[1]!, text, { thread: root });
  await world.say(market, world.others[0]!, "Closing soon");
  await world.call("POST", `/rooms/${enc(id)}/join`, world.me, {});
  await nothingNew(page, id);
});
