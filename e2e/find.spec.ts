import { expect, test, type Page } from "@playwright/test";
import { message, newPage, send, signUp, uniqueName } from "./helpers";
import { World, type Person, type Room } from "./world";

/** Getting to things: a word in a long chat, a day, a public chat. And polls, whose count has to be right for everyone. */
async function start(page: Page): Promise<{ page: Page; world: World; room: Room; ann: Person; bob: Person }> {
  const name = uniqueName("fay");
  await signUp(page, name);
  const world = await World.create("localhost:8008", name);
  const room = await world.addRoom("Harbour");
  const [ann, bob] = world.others as [Person, Person];
  return { page, world, room, ann, bob };
}
const open = async (page: Page, room: Room) => (await page.locator(`.chat-row[data-id="${room.id}"]`).click({ timeout: 20_000 }), await expect(page.locator(".chat .message").first()).toBeVisible({ timeout: 15_000 }));

test("search finds every message with the word, also far up and in threads, and leads to each", async ({ browser }) => {
  test.setTimeout(150_000);
  const { page, world, room, ann, bob } = await start(await newPage(browser));
  const first = await world.say(room, ann, "The Lighthouse closes at nine");
  for (let i = 1; i <= 70; i++) await world.say(room, i % 2 ? ann : bob, `Line ${i}`);
  await world.say(room, bob, "I left my hat at the lighthouse", { thread: first });
  const gone = await world.say(room, bob, "lighthouse, wrong chat");
  await world.remove(room, (await world.said(room)).find((m) => m.id === gone)!);
  const last = await world.say(room, ann, "Meet me by the lighthouse");
  await open(page, room);
  await page.getByRole("button", { name: "Search in chat" }).click();
  const box = page.getByPlaceholder("Search this chat");
  const count = page.locator(".search-count");
  await box.fill("lighthouse");
  await expect(page.locator(`.chat .message[data-id="${last}"]`)).toBeInViewport({ timeout: 15_000 });
  await expect(count).toHaveText(/^1 of/);
  // To the oldest one, one at a time.
  await expect(count).toHaveText("1 of 3", { timeout: 20_000 });
  await box.press("Enter");
  await expect(count).toHaveText("2 of 3");
  // This one is in a thread. The chat shows what that's about, and one click leads to it.
  await expect(page.locator(`.chat .message[data-id="${first}"]`).first()).toBeInViewport({ timeout: 15_000 });
  await page.getByRole("button", { name: "Show in its thread" }).click();
  await expect(page.locator(".info-pane .message", { hasText: "I left my hat at the lighthouse" })).toBeInViewport({ timeout: 15_000 });
  await box.focus();
  await box.press("Enter");
  await expect(count).toHaveText("3 of 3");
  await expect(page.locator(`.chat .message[data-id="${first}"]`).first()).toBeInViewport({ timeout: 15_000 });
  await box.press("Shift+Enter");
  await expect(count).toHaveText("2 of 3");
  await box.fill("submarine");
  await expect(count).toHaveText("No results", { timeout: 15_000 });
  await box.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(page.locator(".chat .composer textarea").first()).toBeVisible();
});

test("a reply in a thread is reached from the search over all chats and by a link to it", async ({ browser }) => {
  const { page, world, room, ann, bob } = await start(await newPage(browser));
  const root = await world.say(room, ann, "What did you lose?");
  const reply = await world.say(room, bob, "My umbrella, a green one", { thread: root });
  for (let i = 1; i <= 40; i++) await world.say(room, i % 2 ? ann : bob, `Yes ${i}`, { thread: root });
  await expect(page.locator(".chat-row .thread-badge")).toHaveText("41", { timeout: 20_000 });
  const target = page.locator(`.info-pane .message[data-id="${reply}"]`);
  await page.getByPlaceholder("Search").first().fill("umbrella");
  await page.locator(".global-search .row", { hasText: "green one" }).first().click({ timeout: 15_000 });
  await expect(target).toBeInViewport({ timeout: 15_000 });
  await expect(page.locator(".toast")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator(".info-pane")).toHaveCount(0);
  // Someone sends a link to it in another chat.
  const other = await world.addRoom("Lost and found");
  await world.say(other, bob, `Look: https://matrix.to/#/${room.id}/${reply}?via=localhost`);
  await open(page, other);
  await page.locator(".chat .message", { hasText: "Look:" }).locator("a").click();
  await expect(target).toBeInViewport({ timeout: 15_000 });
  await expect(page.locator(".chat-header").first()).toContainText("Harbour");
});

test("a date leads to that day, whatever happened first on it", async ({ browser }) => {
  const { page, world, room, ann, bob } = await start(await newPage(browser));
  const early = await world.say(room, ann, "Good morning");
  for (let i = 1; i <= 70; i++) await world.say(room, i % 2 ? ann : bob, `Line ${i}`);
  const said = await world.said(room);
  const target = said.find((m) => m.body === "Line 5")!;
  await world.react(room, bob, target, "👍");
  await open(page, room);
  // The server names the first thing of that day. Nobody can write in the past, so its answer is made up here.
  const answer = async (event: string) => {
    await page.unroute(/timestamp_to_event/);
    await page.route(/timestamp_to_event/, (r) => r.fulfill({ json: { event_id: event, origin_server_ts: 1 }, headers: { "Access-Control-Allow-Origin": "*" } }));
  };
  const go = async () => {
    await page.locator(".date-chip").first().click();
    await page.getByLabel("Date", { exact: true }).fill("2026-01-05");
    await page.getByRole("button", { name: "Go", exact: true }).click();
  };
  await answer(early);
  await go();
  await expect(page.locator(`.chat .message[data-id="${early}"]`)).toBeInViewport({ timeout: 15_000 });
  await page.locator(".chat .to-bottom[aria-label^='Go to newest']").last().click();
  await expect(message(page, "Line 70")).toBeInViewport({ timeout: 15_000 });
  // A message somebody deleted has no place in the chat. Its neighbours do.
  await world.remove(room, target);
  await expect.poll(async () => (await world.said(room)).find((m) => m.id === target.id)!.deleted).toBe(true);
  await answer(target.id);
  await go();
  const next = said.find((m) => m.body === "Line 6")!;
  await expect(page.locator(`.chat .message[data-id="${next.id}"]`)).toBeInViewport({ timeout: 15_000 });
});

test("a public chat is found, and slow answers don't replace newer ones", async ({ browser }) => {
  const { page, world, ann } = await start(await newPage(browser));
  const tag = uniqueName("q").replace("-", "");
  const make = (name: string) => world.call("POST", "/createRoom", ann, { name: `${name} ${tag}`, topic: `All about ${name}`, preset: "public_chat", visibility: "public", room_alias_name: uniqueName("pub") });
  const { room_id } = await make("Herring");
  await make("Cod");
  // The server takes a moment to list them.
  await expect.poll(async () => (await world.call("POST", "/publicRooms", ann, { filter: { generic_search_term: tag } })).chunk.length, { timeout: 30_000 }).toBe(2);
  await page.getByRole("button", { name: /New message/ }).first().click();
  await page.locator(".row", { hasText: "Explore public chats" }).click();
  const box = page.getByPlaceholder("Search public chats");
  // The answer for the first word is the slow one.
  await page.route(/publicRooms/, async (r) => {
    if (r.request().postData()?.includes("Cod")) await new Promise((f) => setTimeout(f, 2500));
    await r.continue().catch(() => undefined);
  });
  await box.fill(`Cod ${tag}`);
  await page.waitForTimeout(600);
  await box.fill(`Herring ${tag}`);
  const hit = page.locator(".dialog .row", { hasText: `Herring ${tag}` });
  await expect(hit).toBeVisible({ timeout: 15_000 });
  await expect(hit).toContainText("All about Herring");
  await page.waitForTimeout(3000);
  await expect(hit).toBeVisible();
  await expect(page.locator(".dialog .row", { hasText: "Cod" })).toHaveCount(0);
  await hit.click();
  await expect(page.locator(".chat-header", { hasText: "Herring" })).toBeVisible({ timeout: 20_000 });
  await send(page, "Is this about fish?");
  await expect.poll(async () => JSON.stringify(await world.call("GET", `/rooms/${encodeURIComponent(room_id)}/messages?dir=b&limit=5`, ann)), { timeout: 15_000 }).toContain("Is this about fish?");
});

test("everyone sees the same count in a poll, one vote each, and no more after its end", async ({ browser }) => {
  const { page, world, room, ann, bob } = await start(await newPage(browser));
  await world.say(room, ann, "Hello");
  await open(page, room);
  await page.getByRole("button", { name: "Attach" }).click();
  await page.getByRole("menuitem", { name: "Poll" }).click();
  const dialog = page.getByRole("dialog", { name: "New poll" });
  await dialog.getByLabel("Question").fill("Fish or soup?");
  await expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
  await dialog.getByLabel("Option 1").fill("Fish");
  await dialog.getByLabel("Option 2").fill("Soup");
  await dialog.getByRole("button", { name: "Create" }).click();
  const poll = page.locator(".poll", { hasText: "Fish or soup?" });
  await expect(poll).toBeVisible({ timeout: 15_000 });
  const enc = encodeURIComponent;
  await expect(poll.locator("xpath=ancestor::*[@data-id][1]").locator(".checks.sending")).toHaveCount(0, { timeout: 15_000 });
  const { chunk } = await world.call("GET", `/rooms/${enc(room.id)}/messages?dir=b&limit=5`, ann);
  const start0 = chunk.find((e: { type: string }) => /poll.start/.test(e.type));
  const body = start0.content["org.matrix.msc3381.poll.start"] ?? start0.content["m.poll.start"] ?? start0.content["m.poll"];
  const [fish, soup] = body.answers.map((a: { id: string }) => a.id) as [string, string];
  const vote = (who: Person, ids: string[]) => world.call("PUT", `/rooms/${enc(room.id)}/send/org.matrix.msc3381.poll.response/${uniqueName("v")}`, who, { "m.relates_to": { rel_type: "m.reference", event_id: start0.event_id }, "org.matrix.msc3381.poll.response": { answers: ids } });
  const option = (name: string) => poll.locator(".poll-answer", { hasText: name });
  await vote(ann, [fish]);
  await expect(poll).toContainText("1 vote", { timeout: 15_000 });
  // What others chose shows once someone has voted.
  await expect(poll).not.toContainText("%");
  await option("Soup").click();
  await expect(option("Soup")).toContainText("50%", { timeout: 15_000 });
  await expect(poll).toContainText("2 votes");
  await vote(bob, [soup]);
  await expect(option("Soup")).toContainText("67%", { timeout: 15_000 });
  // The last word counts, once.
  await vote(ann, [soup]);
  await expect(option("Soup")).toContainText("100%", { timeout: 15_000 });
  await expect(poll).toContainText("3 votes");
  await vote(bob, ["made-up"]);
  await expect(poll).toContainText("2 votes", { timeout: 15_000 });
  await poll.getByRole("button", { name: "End poll" }).click();
  await expect(poll).toContainText("Final results", { timeout: 15_000 });
  await vote(bob, [fish]);
  await world.say(room, bob, "Too late?");
  await expect(message(page, "Too late?")).toBeVisible({ timeout: 15_000 });
  await expect(option("Soup")).toContainText("100%");
  await expect(option("Soup")).toBeDisabled();
  await page.reload();
  await open(page, room);
  await expect(option("Soup")).toContainText("100%", { timeout: 20_000 });
  await expect(poll).toContainText("2 votes");
});
