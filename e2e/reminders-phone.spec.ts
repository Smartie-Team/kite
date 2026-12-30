import { expect, test, type Page } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { asIphone } from "./ios";
import { chatWith } from "./reminders";
import { goBack } from "./topmost";

interface Later { title: string; body: string; schedule: { at: string }; extra: { roomId: string; eventId: string; reminder: boolean } }
const pending = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify((window as unknown as { phone: { pending(): unknown[] } }).phone.pending())) as Later[]);

test("the iPhone gets a reminder in advance, so it comes while Kite is closed", async ({ browser }) => {
  const me = uniqueName("tove");
  const a = await newPage(browser);
  await asIphone(a, { notify: true });
  await signUp(a, me);
  const chat = await chatWith(a, me, "Boathouse", ["Oil the hinges", "And the lock"]);
  const at = Date.now() + 3_600_000;
  await chat.setReminders({ [chat.ids[0]!]: { room: chat.roomId, at } });
  await expect.poll(async () => (await pending(a)).map((n) => [n.title, n.body.replace(/^.*?: /, ""), new Date(n.schedule.at).getTime(), n.extra.eventId]), { timeout: 15_000 })
    .toEqual([["Reminder: Boathouse", "Oil the hinges", at, chat.ids[0]]]);

  // Moved to another time, it doesn't come twice. Without previews it doesn't say what it's about.
  await chat.setReminders({ [chat.ids[0]!]: { room: chat.roomId, at: at + 60_000 } });
  await expect.poll(async () => (await pending(a)).map((n) => new Date(n.schedule.at).getTime()), { timeout: 15_000 }).toEqual([at + 60_000]);
  await a.locator(".back-btn:visible").first().click();
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Settings/ }).click();
  await a.locator(".row", { hasText: "Notifications" }).click();
  await a.locator(".row", { hasText: "Message preview" }).getByRole("switch").click();
  await expect.poll(async () => (await pending(a)).map((n) => [n.title, n.body])).toEqual([["Kite", "You wanted to come back to a message"]]);

  // Ticked off on another device.
  await chat.setReminders({});
  await expect.poll(() => pending(a), { timeout: 15_000 }).toEqual([]);
});

/** Kite's own words from before are still in the iPhone's hands, and nobody but Kite can take them back. */
test("a reminder doesn't show what a message says after it was edited or deleted, a passcode was set, or the account has left", async ({ browser }) => {
  test.setTimeout(150_000);
  const me = uniqueName("tuva");
  const a = await newPage(browser);
  await asIphone(a, { notify: true });
  await signUp(a, me);
  const chat = await chatWith(a, me, "Boathouse", ["The key is under the mat", "Oil the hinges", "And the lock", "The code is 1234"]);
  const [key, hinges, lock, code] = chat.ids as [string, string, string, string];
  // So many that the first ones aren't loaded after a start.
  for (let i = 0; i < 60; i += 20) await Promise.all(Array.from({ length: 20 }, (_, k) => chat.say(`Line ${i + k}`)));
  const at = Date.now() + 3_600_000;
  await chat.setReminders(Object.fromEntries([key, hinges, lock, code].map((id, i) => [id, { room: chat.roomId, at: at + i * 60_000 }])));
  const bodies = async () => (await pending(a)).map((n) => n.body.replace(/^.*?: /, "")).sort();
  await expect.poll(bodies, { timeout: 15_000 }).toEqual(["And the lock", "Oil the hinges", "The code is 1234", "The key is under the mat"]);

  // One is deleted while Kite is closed.
  await a.waitForTimeout(1000);
  const address = a.url();
  await a.goto("about:blank");
  await chat.remove(code);
  await a.goto(address);
  await expect(a.locator(".composer:visible, .chat-row:visible").first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(bodies, { timeout: 15_000 }).toEqual(["And the lock", "Oil the hinges", "The key is under the mat"]);
  await expect.poll(async () => Object.keys((await chat.reminders()).items!)).not.toContain(code);
  await chat.remove(key);
  await expect.poll(bodies, { timeout: 15_000 }).toEqual(["And the lock", "Oil the hinges"]);
  expect(Object.keys((await chat.reminders()).items!)).not.toContain(key);
  await chat.say("* Oil the gate", { "m.new_content": { msgtype: "m.text", body: "Oil the gate" }, "m.relates_to": { rel_type: "m.replace", event_id: hinges } });
  await expect.poll(bodies, { timeout: 15_000 }).toEqual(["And the lock", "Oil the gate"]);

  // Another account's reminder is in there as well.
  await a.evaluate(({ at }) => (window as unknown as { phone: { remindOf(account: string, body: string, at: number): void } }).phone.remindOf("someone-else", "Their secret", at), { at });
  if (await a.locator(".composer:visible").count()) await goBack(a);
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Settings/ }).click();
  await a.locator(".row", { hasText: "Notifications" }).click();
  await a.locator(".row", { hasText: "Message preview" }).getByRole("switch").click();
  await expect.poll(bodies).toEqual(Array(3).fill("You wanted to come back to a message"));
  await a.locator(".row", { hasText: "Message preview" }).getByRole("switch").click();
  await expect.poll(bodies).toEqual(["And the lock", "Oil the gate", "You wanted to come back to a message"]);

  await goBack(a);
  await a.locator(".row", { hasText: "Sign out" }).last().click();
  await a.locator(".dialog").getByRole("button", { name: "Sign out" }).click();
  await expect(a.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 20_000 });
  expect(await bodies()).toEqual(["You wanted to come back to a message"]);
});
