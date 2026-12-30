import { expect, test } from "@playwright/test";
import { message, newPage, openMenuOf, signIn, signUp, uniqueName } from "./helpers";
import { chatWith } from "./reminders";

test("a message comes back when it was asked for, on every device, until it's ticked off", async ({ browser }) => {
  const me = uniqueName("ivo");
  const a = await newPage(browser, { serviceWorkers: "block" });
  await signUp(a, me);
  const chat = await chatWith(a, me, "Boathouse", ["Oil the hinges on Friday", ...Array.from({ length: 40 }, (_, i) => `Line ${i}.\nAnd one more.`)]);
  const b = await newPage(browser, { serviceWorkers: "block" });
  await signIn(b, me);
  await expect(b.locator(".tab-bar")).toBeVisible({ timeout: 30_000 });
  const inbox = (p: typeof a) => p.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Inbox/ });
  await inbox(b).click();

  await openMenuOf(a, "Line 39");
  await a.getByRole("menuitem", { name: "Remind me" }).click();
  await a.getByRole("menuitem", { name: "In an hour" }).click();
  await expect(a.locator(".toast")).toContainText("Reminder: Today at");
  // Not yet, but it's kept, also for the other device. The server learns when, not what.
  await expect(b.getByRole("button", { name: "1 reminder for later" })).toBeVisible({ timeout: 15_000 });
  await expect(b.locator(".reminder")).toHaveCount(0);
  const kept = await chat.reminders();
  expect(Object.keys(kept.items!)).toEqual([chat.ids.at(-1)]);
  expect(Math.abs(kept.items![chat.ids.at(-1)!]!.at - Date.now() - 3_600_000)).toBeLessThan(60_000);
  expect(JSON.stringify(kept)).not.toContain("Line 39");

  // The time comes while Kite is open, for a message far up in the chat.
  await chat.setReminders({ [chat.ids[0]!]: { room: chat.roomId, at: Date.now() + 4000 } });
  await inbox(a).click();
  for (const p of [a, b]) {
    await expect(p.locator(".reminder")).toContainText("Oil the hinges on Friday", { timeout: 15_000 });
    await expect(p.locator(".reminder")).toContainText("Boathouse");
    await expect(inbox(p).locator(".badge")).toHaveText("1");
  }
  // Looking at it doesn't tick it off.
  await b.locator(".reminder .thread-row").click();
  await expect(message(b, "Oil the hinges")).toBeInViewport({ timeout: 15_000 });
  await expect(a.locator(".reminder")).toHaveCount(1);
  await b.locator(".reminder").getByRole("button", { name: "Done" }).click();
  for (const p of [a, b]) {
    await expect(p.locator(".reminder")).toHaveCount(0, { timeout: 15_000 });
    await expect(inbox(p).locator(".badge")).toHaveCount(0);
  }
  expect((await chat.reminders()).items).toEqual({});
});

test("mentions are listed, read or not, and lead to the message", async ({ browser }) => {
  const me = uniqueName("una");
  const a = await newPage(browser);
  await signUp(a, me);
  const chat = await chatWith(a, me, "Orchard", ["Nothing for anyone"]);
  const mention = { "m.mentions": { user_ids: [`@${me}:localhost`] } };
  await chat.say("The ladder is yours to carry", mention);
  await expect(message(a, "The ladder")).toBeVisible({ timeout: 15_000 });
  const root = await chat.say("Who picks the pears?");
  await expect(message(a, "Who picks")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(1500);
  await a.keyboard.press("Escape");
  await expect(a.locator(".composer")).toHaveCount(0);
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Inbox/ }).click();
  await a.getByRole("tab", { name: "Mentions" }).click();
  const rows = a.locator(".mention");
  await expect(rows).toHaveCount(1);
  // A row that's gone for a moment leaves another one under the finger.
  await a.evaluate(() => {
    const counts = Object.assign(window, { counts: [1] }).counts;
    new MutationObserver(() => {
      const n = document.querySelectorAll(".mention").length;
      if (counts.at(-1) !== n) counts.push(n);
    }).observe(document.body, { subtree: true, childList: true });
  });
  await chat.say("You do, on Sunday", { ...mention, "m.relates_to": { rel_type: "m.thread", event_id: root } });
  await expect(rows).toHaveCount(2, { timeout: 15_000 });
  await a.waitForTimeout(1500);
  expect(await a.evaluate(() => (window as unknown as { counts: number[] }).counts)).toEqual([1, 2]);
  await expect(rows.first()).toContainText("You do, on Sunday");
  await expect(rows.first()).toContainText("Orchard › Who picks the pears?");
  await expect(rows.last()).toContainText("The ladder is yours to carry");
  // Only the one in the thread is still unread.
  await expect(rows.first().getByRole("img", { name: "You were mentioned" })).toHaveCount(1);
  await expect(rows.last().getByRole("img", { name: "You were mentioned" })).toHaveCount(0);
  await rows.first().locator("button").click();
  await expect(a.locator(".info-pane .message", { hasText: "You do, on Sunday" })).toBeVisible({ timeout: 15_000 });
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByRole("img", { name: "You were mentioned" })).toHaveCount(0, { timeout: 15_000 });
});
