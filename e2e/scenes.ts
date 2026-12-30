import { expect, type Page } from "@playwright/test";
import { expectTruth, mayLoseConnection, type Room, type Said, type World } from "./world";

interface Start { page: Page; world: World; room: Room }
/** The databases on the device that have this text in them. */
const keptIn = (page: Page, text: string) => page.evaluate(async (text) => {
  const found: string[] = [];
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open(name!); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    for (const store of db.objectStoreNames) {
      const all = await new Promise<unknown[]>((ok, no) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
      if (JSON.stringify(all)?.includes(text)) found.push(`${name!.replace(/@.*/, "")}/${store}`);
    }
    db.close();
  }
  return found;
}, text);

/** What random sessions have found, each in as few steps as it takes. Servers differ in what they count, so each runs on both. */
export const SCENES: Record<string, (s: Start) => Promise<void>> = {
  "the first reply in a new thread shows in the list, also when it came while the connection was gone": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    await expectTruth(page, world, "before");
    mayLoseConnection(page);
    await page.context().setOffline(true);
    await world.say(room, bob, "I do", { thread: root });
    await page.waitForTimeout(6000);
    await page.context().setOffline(false);
    await expectTruth(page, world, "after");
  },
  "a deleted reply no longer counts as unread": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    for (const text of ["I do", "Or not", "Yes, I do"]) await world.say(room, bob, text, { thread: root, mention: text === "Or not" });
    await expectTruth(page, world, "three replies");
    await world.remove(room, (await world.said(room)).find((m) => m.body === "Or not")!);
    await expectTruth(page, world, "the one with the mention is deleted");
    for (const m of (await world.said(room)).filter((m) => m.thread && !m.deleted)) await world.remove(room, m);
    await expectTruth(page, world, "all of them are deleted");
    await page.reload();
    await expectTruth(page, world, "after a restart");
    await world.say(room, bob, "Someone has to", { thread: root });
    await expectTruth(page, world, "a new one");
  },
  "writing on another device reads the chat here, and leaves its threads alone": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    await world.say(room, bob, "I do", { thread: root });
    await world.say(room, bob, "And who brings salt?", { mention: true });
    await expectTruth(page, world, "before");
    await world.say(room, world.me, "I bring salt");
    await expectTruth(page, world, "after");
  },
  "editing, reacting, deleting and a new name on another device leave the chat unread": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    await world.say(room, world.me, "I bring salt");
    await world.say(room, world.me, "And pepper");
    const root = await world.say(room, ann, "Who brings bread?");
    await world.say(room, bob, "I do", { thread: root });
    await expectTruth(page, world, "before");
    const mine = async (body: string) => (await world.said(room)).find((m) => m.body === body)!;
    await world.edit(room, await mine("I bring salt"), "I bring sugar");
    await expectTruth(page, world, "an own message edited");
    await world.react(room, world.me, await mine("I bring sugar"), "👍");
    await world.react(room, world.me, await mine("I do"), "👍");
    await expectTruth(page, world, "own reactions");
    await world.remove(room, await mine("And pepper"));
    await expectTruth(page, world, "an own message deleted");
    await world.call("PUT", `/profile/${encodeURIComponent(world.me.id)}/displayname`, world.me, { displayname: "Rita the Great" });
    await page.waitForTimeout(1000);
    await expectTruth(page, world, "a new name");
    await page.reload();
    await expectTruth(page, world, "after a restart");
  },
  "deleting the only reply of a thread while the chat is open leaves nothing unread": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?", { mention: true });
    await page.locator(`.chat-row[data-id="${room.id}"]`).click();
    await expect(page.locator(".chat-row .badge")).toHaveCount(0, { timeout: 15_000 });
    room.read.set("main", root);
    await world.say(room, bob, "I do", { thread: root });
    await expectTruth(page, world, "a reply");
    await world.remove(room, (await world.said(room)).find((m) => m.body === "I do")!);
    await expectTruth(page, world, "it's deleted");
    await world.say(room, world.me, "Then I will");
    await expectTruth(page, world, "an own message");
  },
  "a reply that's deleted while its thread is updated takes no other reply with it": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    const first = await world.say(room, bob, "I do", { thread: root });
    await expectTruth(page, world, "before");
    await page.locator(`.chat-row[data-id="${room.id}"]`).click();
    const comments = page.locator(`.chat .message[data-id="${root}"] .comments`);
    await comments.click();
    await expect(page.locator(".info-pane .message", { hasText: "I do" })).toBeVisible();
    room.read.set("main", root).set(root, first);
    let deleted = () => {};
    const gone = new Promise<void>((r) => (deleted = r));
    // The server first says how many replies there are without the deleted one, and then that it's deleted.
    await page.route(/\/rooms\/[^/]+\/event\//, async (r) => {
      await gone;
      await r.continue().catch(() => undefined);
    });
    await page.route(/\/sync\?/, async (r) => {
      const res = await r.fetch().catch(() => null);
      if (!res) return void r.abort().catch(() => undefined);
      if ((await res.text()).includes("m.room.redaction")) await new Promise((f) => setTimeout(f, 2000));
      await r.fulfill({ response: res }).catch(() => undefined);
    });
    await world.say(room, world.me, "And I bring cheese", { thread: root });
    await expect(page.locator(".info-pane .message", { hasText: "And I bring cheese" })).toBeVisible();
    await world.remove(room, (await world.said(room)).find((m) => m.id === first)!);
    deleted();
    await expect(page.locator(".info-pane .message", { hasText: "I do" })).toHaveCount(0, { timeout: 10_000 });
    await expectTruth(page, world, "after");
    await expect(comments).toContainText("1 ", { timeout: 10_000 });
    await expect(page.locator(".info-pane .message", { hasText: "And I bring cheese" })).toBeVisible();
  },
  "an own reply in a thread that was deleted before it came doesn't mark the chat as read": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    await world.say(room, world.me, "Good question");
    await expectTruth(page, world, "before");
    mayLoseConnection(page);
    await page.context().setOffline(true);
    await world.say(room, bob, "And who brings salt?", { mention: true });
    const id = await world.say(room, world.me, "Me", { thread: root });
    await world.remove(room, (await world.said(room)).find((m) => m.id === id)!);
    await page.waitForTimeout(6000);
    await page.context().setOffline(false);
    await expectTruth(page, world, "after");
    await page.reload();
    await expectTruth(page, world, "after a restart");
  },
  "a chat that was read elsewhere in a long gap still shows what came after": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    await world.say(room, ann, "Who brings bread?");
    await expectTruth(page, world, "before");
    mayLoseConnection(page);
    await page.context().setOffline(true);
    // Neither the message that was read last nor all the new ones are among the news.
    const read = await world.say(room, bob, "I do");
    await world.readElsewhere(room, (await world.said(room)).find((m) => m.id === read)!);
    for (let i = 1; i <= 14; i++) await world.say(room, ann, `Line ${i}`, { mention: i === 13 });
    await world.react(room, world.me, (await world.said(room))[0]!, "👍");
    await page.waitForTimeout(6000);
    room.gap = true;
    await page.context().setOffline(false);
    await expectTruth(page, world, "after");
  },
  "what was unread before a long gap still is after it": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, world.me, "I bring salt");
    await world.readElsewhere(room, (await world.said(room))[0]!);
    for (const text of ["Good", "Then I bring bread", "And cheese"]) await world.say(room, bob, text, { mention: text === "Good" });
    await expectTruth(page, world, "before");
    mayLoseConnection(page);
    await page.context().setOffline(true);
    for (let i = 1; i <= 12; i++) await world.say(room, ann, `Slice ${i}`, { thread: root });
    // Tuwunel counts from here.
    await world.say(room, world.me, "Enough", { thread: root });
    await page.waitForTimeout(6000);
    await page.context().setOffline(false);
    await expectTruth(page, world, "after");
  },
  "replies further back than the news after a long gap stay unread too": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    await world.say(room, bob, "I do", { thread: root });
    await expectTruth(page, world, "before");
    mayLoseConnection(page);
    await page.context().setOffline(true);
    await world.say(room, bob, "And cheese", { thread: root });
    // This thread is all new.
    await world.say(room, bob, "What kind?", { thread: await world.say(room, bob, "There's wine as well") });
    await world.say(room, ann, "Red", { thread: await world.say(room, ann, "And juice") });
    for (let i = 1; i <= 14; i++) await world.say(room, ann, `Row ${i}`);
    await world.say(room, world.me, "I bring salt");
    for (let i = 1; i <= 4; i++) await world.say(room, ann, `Line ${i}`);
    await page.waitForTimeout(6000);
    await page.context().setOffline(false);
    await expectTruth(page, world, "after");
  },
  "a reply that's deleted while its thread loads doesn't come back": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    await expectTruth(page, world, "before");
    let news = () => {};
    const known = new Promise<void>((r) => (news = r));
    let asked = () => {};
    const loading = new Promise<void>((r) => (asked = r));
    let said = () => {};
    const both = new Promise<void>((r) => (said = r));
    // The answer still has the reply, and comes after the news that it's deleted.
    await page.route(/\/relations\//, async (r) => {
      await both;
      const res = await r.fetch().catch(() => null);
      if (!res) return void r.abort().catch(() => undefined);
      asked();
      await known;
      await r.fulfill({ response: res }).catch(() => undefined);
    });
    page.on("response", async (r) => {
      if (/\/sync\?/.test(r.url()) && (await r.text().catch(() => "")).includes("m.room.redaction")) setTimeout(news, 500);
    });
    const id = await world.say(room, bob, "Not me", { thread: root });
    const stays = await world.say(room, bob, "I do", { thread: root });
    said();
    await loading;
    await world.remove(room, (await world.said(room)).find((m) => m.id === id)!);
    await known;
    await expectTruth(page, world, "after");
    await page.locator(`.chat-row[data-id="${room.id}"]`).click();
    await expect(page.locator(`.chat .message[data-id="${root}"]`)).toBeVisible();
    await expect(page.locator(".chat .message", { hasText: "Not me" })).toHaveCount(0);
    await page.locator(`.chat .message[data-id="${root}"] .comments`).click();
    await expect(page.locator(`.info-pane .message[data-id="${stays}"]`)).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".info-pane .message", { hasText: "Not me" })).toHaveCount(0);
  },
  "replies deleted while Kite is closed are gone when it opens again, also after a long gap": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    const replies = [await world.say(room, bob, "I do", { thread: root }), await world.say(room, bob, "Not me", { thread: root })];
    await expectTruth(page, world, "before");
    await page.waitForTimeout(1500);
    const here = page.url();
    await page.goto("about:blank");
    for (const m of (await world.said(room)).filter((m) => replies.includes(m.id))) await world.remove(room, m);
    for (let i = 1; i <= 14; i++) await world.react(room, ann, { id: root } as Said, `${i}`);
    await page.goto(here);
    await expectTruth(page, world, "after");
    await page.locator(`.chat-row[data-id="${room.id}"]`).click();
    await expect(page.locator(`.chat .message[data-id="${root}"]`)).toBeVisible();
    await expect(page.locator(`.chat .message[data-id="${root}"] .comments`)).toHaveCount(0);
  },
  "the last reply deleted while Kite is closed isn't the last any more": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    const replies = [await world.say(room, bob, "I do", { thread: root }), await world.say(room, bob, "Not me", { thread: root })];
    await expectTruth(page, world, "before");
    await page.waitForTimeout(1500);
    const here = page.url();
    await page.goto("about:blank");
    for (const m of (await world.said(room)).filter((m) => replies.includes(m.id) && m.body === "Not me")) await world.remove(room, m);
    for (let i = 1; i <= 14; i++) await world.react(room, ann, { id: root } as Said, `${i}`);
    await page.goto(here);
    await expectTruth(page, world, "after");
  },
  "a deleted reply doesn't come back with an answer that was on its way": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    await expectTruth(page, world, "before");
    let deleted = () => {};
    const gone = new Promise<void>((r) => (deleted = r));
    let asked = () => {};
    const waiting = new Promise<void>((r) => (asked = r));
    await page.route(/\/rooms\/[^/]+\/event\//, async (r) => {
      const res = await r.fetch().catch(() => null);
      if (!res) return void r.abort().catch(() => undefined);
      if ((await res.text()).includes("Yes, I do")) asked();
      await gone;
      await r.fulfill({ response: res }).catch(() => undefined);
    });
    page.on("response", async (r) => {
      if (/\/sync\?/.test(r.url()) && (await r.text().catch(() => "")).includes("m.room.redaction")) setTimeout(deleted, 500);
    });
    const id = await world.say(room, bob, "Yes, I do", { thread: root });
    await waiting;
    await world.remove(room, (await world.said(room)).find((m) => m.id === id)!);
    await gone;
    const row = page.locator(`.chat-row[data-id="${room.id}"]`);
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(100);
      expect(await row.innerText()).not.toContain("Yes, I do");
    }
    await expectTruth(page, world, "after");
  },
  "nothing of a deleted reply stays on the device": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    await world.say(room, ann, "I do", { thread: root });
    const id = await world.say(room, bob, "My secret bakery", { thread: root });
    await expectTruth(page, world, "before");
    const kept = () => keptIn(page, "My secret bakery");
    await expect.poll(kept, { timeout: 30_000 }).not.toEqual([]);
    await page.waitForTimeout(12_000);
    await world.remove(room, (await world.said(room)).find((m) => m.id === id)!);
    await expectTruth(page, world, "deleted");
    await expect.poll(kept, { timeout: 60_000 }).toEqual([]);
  },
  "a reply deleted right before Kite was closed doesn't come back": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    const id = await world.say(room, bob, "Yes, I do", { thread: root });
    await expectTruth(page, world, "before");
    // Kite writes down what it has every ten seconds.
    await page.waitForTimeout(12_000);
    await world.remove(room, (await world.said(room)).find((m) => m.id === id)!);
    await expectTruth(page, world, "deleted");
    await page.route(/\/(sync|relations|threads|event)\b/, async (r) => {
      await new Promise((done) => setTimeout(done, r.request().url().includes("/sync") ? 1500 : 3000));
      await r.continue().catch(() => undefined);
    });
    await page.reload();
    await expect(page.locator(`.chat-row[data-id="${room.id}"]`)).toBeVisible({ timeout: 15_000 });
    const seen: string[] = [];
    for (let i = 0; i < 60; i++) {
      const text = await page.locator(`.chat-row[data-id="${room.id}"]`).innerText().catch(() => "");
      const now = `${text.includes("Yes, I do")}`;
      if (seen.at(-1)?.split(" ")[0] !== now) seen.push(`${now} ${i * 100}`);
      await page.waitForTimeout(100);
    }
    expect(seen, "whether the row had the deleted text, and since when").toEqual(["false 0"]);
    await expectTruth(page, world, "after a restart");
  },
  "an old message deleted in a gap leaves no text on the device": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const id = await world.say(room, bob, "My secret bakery");
    for (let i = 1; i <= 80; i++) await world.say(room, i % 2 ? ann : bob, `Line ${i}`);
    await expectTruth(page, world, "before");
    const kept = () => keptIn(page, "My secret bakery");
    await expect.poll(kept, { timeout: 40_000 }).toContain("kite-history/rooms");
    // After a start only the newest messages are in memory. The deleted one isn't.
    await page.reload();
    await expectTruth(page, world, "after a start");
    await page.waitForTimeout(4000);
    mayLoseConnection(page);
    await page.context().setOffline(true);
    await world.remove(room, (await world.said(room)).find((m) => m.id === id)!);
    for (let i = 81; i <= 120; i++) await world.say(room, i % 2 ? ann : bob, `Line ${i}`);
    room.gap = true;
    await page.waitForTimeout(3000);
    await page.context().setOffline(false);
    await expect(page.locator(`.chat-row[data-id="${room.id}"]`)).toContainText("Line 120", { timeout: 30_000 });
    await expect.poll(kept, { timeout: 45_000 }).toEqual([]);
  },
  ...Object.fromEntries([0, 14].map((between) => [`what the device kept doesn't bring back a reply that was deleted meanwhile${between ? ", further up" : ""}`, async ({ page, world, room }: Start) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    const id = await world.say(room, bob, "Yes, I do", { thread: root });
    await expectTruth(page, world, "before");
    // The list of threads is asked for after a start, and the messages are written down every ten seconds.
    await page.reload();
    await expect.poll(() => keptIn(page, "Yes, I do"), { timeout: 40_000 }).toEqual(expect.arrayContaining(["kite-history/rooms", "kite-threads/rooms"]));
    const here = page.url();
    await page.goto("about:blank");
    await world.remove(room, (await world.said(room)).find((m) => m.id === id)!);
    for (let i = 1; i <= between; i++) await world.react(room, ann, { id: root } as Said, `${i}`);
    await page.goto(here);
    const row = page.locator(`.chat-row[data-id="${room.id}"]`);
    await expect(row).toBeVisible({ timeout: 15_000 });
    // The news come first, and then what was kept is read.
    await page.waitForTimeout(700);
    const shown: number[] = [];
    for (let i = 0; i < 60; i++) {
      if ((await row.innerText()).includes("Yes, I do")) shown.push(i);
      await page.waitForTimeout(100);
    }
    expect(shown, "when the row had the deleted reply").toEqual([]);
    await expectTruth(page, world, "after");
    await expect.poll(() => keptIn(page, "Yes, I do"), { timeout: 20_000 }).toEqual([]);
  }])),
  "what came after joining stays unread, whatever someone does on another device": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    await world.say(room, ann, "Who brings bread?");
    await world.say(room, bob, "And who brings salt?", { mention: true });
    await expectTruth(page, world, "before");
    await world.react(room, world.me, (await world.said(room)).at(-1)!, "👍");
    await page.waitForTimeout(1500);
    await page.reload();
    await expectTruth(page, world, "after a reaction and a restart");
  },
  "replies that came while the connection was gone stay unread after writing in the chat elsewhere": async ({ page, world, room }) => {
    const [ann, bob] = world.others as [World["me"], World["me"]];
    const root = await world.say(room, ann, "Who brings bread?");
    await expectTruth(page, world, "before");
    mayLoseConnection(page);
    await page.context().setOffline(true);
    await world.say(room, bob, "I do", { thread: root });
    await world.say(room, bob, "And cheese", { thread: root, mention: true });
    await world.say(room, world.me, "I bring salt");
    await page.waitForTimeout(6000);
    await page.context().setOffline(false);
    await expectTruth(page, world, "after");
    await page.reload();
    await expectTruth(page, world, "after a restart");
  },
};
/** A chat that both the server and the page know. */
export async function setScene(page: Page, world: World): Promise<Start> {
  const room = await world.addRoom("Harbour");
  await expect(page.locator(".chat-row")).toHaveCount(1, { timeout: 20_000 });
  return { page, world, room };
}
