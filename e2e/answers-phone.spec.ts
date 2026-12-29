import { expect, test, type Page } from "@playwright/test";
import { groupWithBot, join } from "./bot";
import { newPage, signUp, uniqueName } from "./helpers";
import { asIphone } from "./ios";
import { choose, locked, openPasscode } from "./passcodes";

interface Given { id?: string; kind: "reply" | "read"; text?: string; at?: number; account?: string; about: { roomId: string; eventId?: string; threadId?: string } }
let n = 0;
/** What the app around the page does when someone uses a button on a notification. It asks again until the answer is done. */
const give = (a: Page, given: Given) =>
  a.evaluate(async (given) => {
    const w = window as unknown as { phone: { answers: object[] }; kiteBackground: { answer(): Promise<void> } };
    w.phone.answers.push(given);
    localStorage.setItem("phone.answers", JSON.stringify(w.phone.answers));
    await Promise.all([w.kiteBackground.answer(), w.kiteBackground.answer()]);
    await w.kiteBackground.answer();
  }, { id: `given${n++}`, at: Date.now(), ...given });
const waiting = (a: Page) => a.evaluate(() => (window as unknown as { phone: { answers: unknown[] } }).phone.answers.length);

async function inList(a: Page) {
  const name = uniqueName("nina");
  await asIphone(a);
  await signUp(a, name);
  const bot = await groupWithBot(`@${name}:localhost`, "Harbour");
  await join(a, "Harbour");
  await a.goBack();
  return { bot, row: a.locator(".chat-row:visible", { hasText: "Harbour" }) };
}

test("a reply on a notification goes out once, to the right place, and what it's about counts as read", async ({ browser }) => {
  const a = await newPage(browser);
  const { bot, row } = await inList(a);
  const about = await bot.say("Which boat?");
  await expect(row.locator(".badge")).toHaveText("1", { timeout: 15_000 });
  await give(a, { kind: "reply", text: " The **blue** one ", about: { roomId: bot.id, eventId: about } });
  await expect.poll(async () => (await bot.messages()).map((m) => m.content.body), { timeout: 15_000 }).toEqual(["The **blue** one", "Which boat?"]);
  // In a group it says which message it answers.
  const [mine] = await bot.messages();
  expect(mine!.content).toMatchObject({ formatted_body: "The <strong>blue</strong> one", "m.relates_to": { "m.in_reply_to": { event_id: about } }, "m.mentions": { user_ids: [bot.user] } });
  await expect(row.locator(".badge")).toHaveCount(0, { timeout: 15_000 });
  expect(await waiting(a)).toBe(0);

  // In a thread. The push itself doesn't say so.
  const inThread = await bot.say("With sails?", about);
  await expect(row).toContainText("With sails?", { timeout: 15_000 });
  await give(a, { kind: "reply", text: "Yes, two", about: { roomId: bot.id, eventId: inThread } });
  await expect.poll(async () => (await bot.messages())[0]!.content, { timeout: 15_000 }).toMatchObject({ body: "Yes, two", "m.relates_to": { rel_type: "m.thread", event_id: about } });
});

test("marking as read on a notification leaves what came after it unread", async ({ browser }) => {
  const a = await newPage(browser);
  const { bot, row } = await inList(a);
  await bot.say("One");
  const second = await bot.say("Two");
  await bot.say("Three");
  await expect(row.locator(".badge")).toHaveText("3", { timeout: 15_000 });
  await give(a, { kind: "read", about: { roomId: bot.id, eventId: second } });
  await expect(row.locator(".badge")).toHaveText("1", { timeout: 15_000 });
  // An older notification takes nothing back.
  await give(a, { kind: "read", about: { roomId: bot.id, eventId: (await bot.messages()).at(-1)!.event_id } });
  await expect(row.locator(".badge")).toHaveText("1");
});

test("a reply that couldn't go out in time waits as a draft, and one for another account waits for it", async ({ browser }) => {
  const a = await newPage(browser);
  const { bot, row } = await inList(a);
  const about = await bot.say("Which boat?");
  await expect(row.locator(".badge")).toHaveText("1", { timeout: 15_000 });
  await give(a, { kind: "reply", text: "The blue one", at: Date.now() - 3_600_000, about: { roomId: bot.id, eventId: about } });
  await expect(row).toContainText("The blue one");
  await give(a, { kind: "reply", text: "Not mine", account: "someone else", about: { roomId: "!gone:localhost" } });
  expect(await waiting(a)).toBe(1);
  await row.click();
  await expect(a.locator(".composer textarea").last()).toHaveValue("The blue one", { timeout: 15_000 });
  expect((await bot.messages()).map((m) => m.content.body)).toEqual(["Which boat?"]);
});

test("behind a passcode a reply waits until Kite is open, also when it starts again", async ({ browser }) => {
  const a = await newPage(browser);
  const { bot } = await inList(a);
  const about = await bot.say("Which boat?");
  await openPasscode(a);
  await a.getByRole("button", { name: /passcode/i }).first().click();
  await choose(a, "258000");
  await a.reload();
  await locked(a);
  await a.evaluate((given) => localStorage.setItem("phone.answers", JSON.stringify([given])), { id: "early", kind: "reply", text: "The blue one", at: Date.now(), about: { roomId: bot.id, eventId: about } });
  await a.reload();
  await locked(a);
  await a.waitForTimeout(3000);
  expect(await bot.messages()).toHaveLength(1);
  for (const d of "258000") await a.locator(".keypad").getByRole("button", { name: d, exact: true }).click();
  await expect.poll(async () => (await bot.messages())[0]!.content.body, { timeout: 20_000 }).toBe("The blue one");
});
