import { expect, test, type Page } from "@playwright/test";
import { message, newPage, signUp, uniqueName } from "./helpers";
import { expectTruth, World, type Person, type Room } from "./world";

/** What counts as read, after everything that can happen to a message. The cases are those of Element's read receipt tests. */
interface Case { page: Page; world: World; room: Room; ann: Person; bob: Person; row: ReturnType<Page["locator"]>; is: (why: string) => Promise<void>; restart: (why: string) => Promise<void>; open: () => Promise<void>; thread: (root: string, last: string) => Promise<void>; leave: () => Promise<void> }
async function start(page: Page): Promise<Case> {
  const name = uniqueName("rita");
  await signUp(page, name);
  const world = await World.create("localhost:8008", name);
  const room = await world.addRoom("Harbour");
  const [ann, bob] = world.others as [Person, Person];
  const row = page.locator(`.chat-row[data-id="${room.id}"]`);
  await expect(row).toBeVisible({ timeout: 20_000 });
  const is = (why: string) => expectTruth(page, world, why);
  return {
    page, world, room, ann, bob, row, is,
    restart: async (why) => (await page.reload(), await is(`${why}, after a restart`)),
    /** Opens the chat and looks at its end. */
    open: async () => {
      await row.click();
      const last = (await world.said(room)).filter((m) => !m.thread && !m.deleted).at(-1)!;
      await expect(message(page, last.body)).toBeVisible({ timeout: 15_000 });
      await page.locator(`.chat .message[data-id="${last.id}"]`).last().scrollIntoViewIfNeeded();
      room.read.set("main", last.id);
    },
    thread: async (root, last) => {
      await page.locator(`.chat .message[data-id="${root}"] .comments`).first().click();
      await page.locator(`.info-pane .message[data-id="${last}"]`).scrollIntoViewIfNeeded();
      room.read.set(root, last);
    },
    leave: async () => {
      for (let i = 0; i < 12 && (await page.locator(".chat .composer").first().isVisible()); i++) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(150);
      }
      await expect(page.locator(".chat .composer")).toHaveCount(0);
    },
  };
}

test("reading a chat leaves its threads unread, and reading one thread leaves the others and the chat unread", async ({ browser }) => {
  const { world, room, ann, bob, is, restart, open, thread, leave } = await start(await newPage(browser));
  const [bread, salt] = [await world.say(room, ann, "Who brings bread?"), await world.say(room, ann, "Who brings salt?")];
  await world.say(room, bob, "Me, again", { thread: bread, mention: true });
  const bakery = await world.say(room, bob, "From the bakery", { thread: bread });
  const never = await world.say(room, bob, "Never me", { thread: salt });
  await is("two threads");
  await open();
  await is("the chat was read");
  await leave();
  await restart("the chat was read");
  await open();
  await thread(bread, bakery);
  await is("one thread was read");
  await leave();
  await restart("one thread was read");
  // The message a thread starts with is in the thread, too. Seeing it there says nothing about the chat.
  await world.say(room, ann, "And who brings butter?");
  await world.say(room, bob, "Fine, me", { thread: salt });
  await is("news in the chat and in the other thread");
  await world.readElsewhere(room, { id: never, thread: salt });
  await is("the other thread was partly read on the phone");
  await restart("the other thread was partly read on the phone");
});

test("what happens to messages that were read leaves everything read", async ({ browser }) => {
  const { world, room, ann, bob, is, restart, open, thread, leave } = await start(await newPage(browser));
  const bread = await world.say(room, ann, "Who brings bread?");
  await world.say(room, ann, "And salt?");
  await world.say(room, bob, "I do", { thread: bread });
  const always = await world.say(room, bob, "I always do", { thread: bread });
  await open();
  await thread(bread, always);
  await is("all read");
  await leave();
  const get = async (body: string) => (await world.said(room)).find((m) => m.body === body)!;
  for (const body of ["And salt?", "I always do"]) {
    await world.edit(room, await get(body), `${body} Really.`);
    await is(`"${body}" was edited`);
    await world.react(room, bob, await get(`${body} Really.`), "👍");
    await is(`"${body}" got a reaction`);
  }
  await restart("edits and reactions");
  // These are the ones the receipts are on.
  for (const body of ["And salt? Really.", "I always do Really."]) {
    await world.remove(room, await get(body));
    await is(`"${body}" was deleted`);
  }
  await restart("deleted");
  await world.say(room, bob, "One more thing", { thread: bread });
  await is("one new reply");
  await world.say(room, bob, "And another");
  await is("one new message");
  await restart("both new");
  await world.edit(room, await get("Who brings bread?"), "Who brings cake?");
  await world.react(room, ann, await get("One more thing"), "👍");
  await is("an edit and a reaction next to something unread");
});

test("a chat marked as read stays so with all its threads, also while someone scrolls up through them", async ({ browser }) => {
  test.setTimeout(150_000);
  const { page, world, room, ann, bob, row, is, restart, open, thread, leave } = await start(await newPage(browser));
  const [bread, salt] = [await world.say(room, ann, "Who brings bread?"), await world.say(room, ann, "Who brings salt?")];
  await world.say(room, bob, "I do", { thread: bread });
  await world.say(room, bob, "Not me", { thread: salt, mention: true });
  for (let i = 1; i <= 60; i++) await world.say(room, i % 2 ? ann : bob, `Line ${i}`);
  await is("a lot unread");
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark as read" }).click();
  await world.allRead(room);
  await is("marked as read");
  await restart("marked as read");
  await open();
  // The old threads load on the way up.
  await expect.poll(async () => {
    await page.locator(".chat .message").first().scrollIntoViewIfNeeded().catch(() => undefined);
    return page.locator(".chat .message", { hasText: "Who brings bread?" }).count();
  }, { timeout: 20_000 }).toBeGreaterThan(0);
  await is("paged up to old threads");
  await expect(page.locator(".chat .thread-badge")).toHaveCount(0);
  const yes = await world.say(room, bob, "I still do", { thread: bread });
  await is("a new reply in an old thread");
  await thread(bread, yes);
  await is("that was read");
  await leave();
  await world.say(room, bob, "Still not me", { thread: salt });
  await restart("a new reply in the other one");
});

test("a chat marked as read stays so when the server first says that nothing is unread, and only then why", async ({ browser }) => {
  const { page, world, room, ann, bob, row, is, restart } = await start(await newPage(browser, { serviceWorkers: "block" }));
  // Synapse does this now and then. Here it always does: what it says about receipts comes one answer later.
  let late: unknown[] = [];
  let marking = false;
  let parts = 0;
  await page.route(/\/sync(\?|$)/, async (route) => {
    if (route.request().method() === "OPTIONS") return route.continue();
    try {
      if (late.length) {
        const since = new URL(route.request().url()).searchParams.get("since");
        const join = { [room.id]: { timeline: { events: [], limited: false, prev_batch: since }, ephemeral: { events: late }, unread_notifications: { notification_count: 0, highlight_count: 0 } } };
        late = [];
        return await route.fulfill({ json: { next_batch: since, rooms: { join } }, headers: { "Access-Control-Allow-Origin": "*" } });
      }
      const response = await route.fetch({ timeout: 60_000 });
      const news = await response.json();
      const here = news.rooms?.join?.[room.id];
      if (marking && here?.unread_notifications?.notification_count === 0) {
        parts++;
        late = here.ephemeral?.events?.filter((e: { type: string }) => e.type === "m.receipt") ?? [];
        if (late.length) here.ephemeral.events = [];
      }
      await route.fulfill({ response, json: news });
    } catch { /* The page has gone, or gave up on the request. */ }
  });
  const [bread, salt] = [await world.say(room, ann, "Who brings bread?"), await world.say(room, ann, "Who brings salt?")];
  await world.say(room, bob, "I do", { thread: bread });
  await world.say(room, bob, "Not me", { thread: salt, mention: true });
  for (let i = 1; i <= 30; i++) await world.say(room, i % 2 ? ann : bob, `Line ${i}`);
  await is("a lot unread");
  marking = true;
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark as read" }).click();
  await world.allRead(room);
  await is("marked as read");
  expect(parts).toBeGreaterThan(0);
  await restart("marked as read");
});

test("an app that knows nothing of threads reads them along with the chat, up to where it got", async ({ browser }) => {
  const { world, room, ann, bob, is, restart } = await start(await newPage(browser));
  const bread = await world.say(room, ann, "Who brings bread?");
  await world.say(room, bob, "I do", { thread: bread });
  const salt = await world.say(room, ann, "And salt?");
  await world.say(room, bob, "I do that, too", { thread: bread });
  await world.say(room, ann, "Thanks");
  await is("before");
  await world.readAllElsewhere(room, salt);
  await is("read up to the salt");
  await restart("read up to the salt");
  const last = await world.say(room, bob, "Welcome", { thread: bread });
  await world.readAllElsewhere(room, last);
  await is("read up to a reply in the thread");
  await restart("read up to a reply in the thread");
  await world.say(room, bob, "See you", { thread: bread });
  await is("and one more");
});

test("tells the server what was read, and where", async ({ browser }) => {
  const page = await newPage(browser);
  const { world, room, ann, bob, row, open, thread, leave } = await start(page);
  const bread = await world.say(room, ann, "Who brings bread?");
  const last = await world.say(room, ann, "And salt?");
  await world.say(room, bob, "I do", { thread: bread });
  const reply = await world.say(room, bob, "I always do", { thread: bread });
  const sent: [string, string | undefined][] = [];
  page.on("request", (r) => {
    const m = /\/receipt\/m\.read\/([^/?]+)/.exec(r.url());
    if (m) sent.push([decodeURIComponent(m[1]!), (r.postDataJSON() as { thread_id?: string } | null)?.thread_id]);
  });
  await expect(row.locator(".thread-badge")).toHaveText("2", { timeout: 15_000 });
  await open();
  await expect.poll(() => sent).toEqual([[last, "main"]]);
  // Nobody has seen the thread yet, so nothing may say so.
  await world.react(room, bob, (await world.said(room)).find((m) => m.id === bread)!, "👍");
  await page.waitForTimeout(1500);
  expect(sent.filter(([, where]) => where !== "main")).toEqual([]);
  sent.length = 0;
  await thread(bread, reply);
  await expect.poll(() => sent).toContainEqual([reply, bread]);
  await leave();
  // Once is enough, and nothing goes back.
  sent.length = 0;
  await open();
  await page.waitForTimeout(1500);
  expect(sent).toEqual([]);
  // And the others get to see it.
  const { rooms } = await world.call("GET", "/sync?timeout=0", ann);
  const shown = rooms.join[room.id].ephemeral.events.find((e: { type: string }) => e.type === "m.receipt").content;
  const mine = Object.entries(shown as Record<string, { "m.read": Record<string, { thread_id: string }> }>).map(([id, r]) => [r["m.read"][world.me.id]?.thread_id, id]);
  expect(mine).toContainEqual([bread, reply]);
  // In the chat it may stand on the reaction that came last.
  expect(mine.map(([where]) => where).sort()).toEqual([bread, "main"].sort());
});
