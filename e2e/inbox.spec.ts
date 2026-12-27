import { expect, test } from "@playwright/test";
import { message, newPage, openMenuOf, send, signUp, uniqueName } from "./helpers";

test("the inbox shows what's unread by chat, and empties without opening anything", async ({ browser }) => {
  test.setTimeout(180_000);
  const [aName, bName] = [uniqueName("nora"), uniqueName("otto")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  const shot = async (n: string) => process.env.SHOTS && (await a.waitForTimeout(500), await a.screenshot({ path: `${process.env.SHOTS}/${n}.png` }));
  const inbox = a.locator(".inbox");
  const head = (name: string) => inbox.locator(".inbox-head", { hasText: name });

  // Two groups with both people in them, and a chat between the two.
  const group = async (name: string) => {
    await b.getByRole("button", { name: /New message/ }).first().click();
    await b.locator(".row", { hasText: "New group" }).click();
    await b.locator(".people-picker input").fill(`@${aName}:localhost`);
    await b.locator(".people-picker .row", { hasText: aName }).first().click();
    await b.getByRole("button", { name: "Next" }).click();
    await b.getByLabel("Group name").fill(name);
    await b.getByRole("button", { name: "Create", exact: true }).click();
    await expect(b.locator(".chat-header")).toContainText(name, { timeout: 15_000 });
    await a.locator(".chat-row", { hasText: name }).click({ timeout: 15_000 });
    await a.getByRole("button", { name: /^Join/ }).click();
    await expect(a.locator(".composer")).toBeVisible({ timeout: 15_000 });
  };
  const threadIn = async (first: string, ...replies: string[]) => {
    await send(b, first);
    await openMenuOf(b, first);
    await b.getByRole("menuitem", { name: "Reply in thread" }).click();
    for (const r of replies) await send(b, r);
    await expect(message(b, replies.at(-1)!).getByRole("img", { name: "Sent" })).toBeVisible();
    await b.locator(".info-pane").getByRole("button", { name: "Back" }).click();
    await expect(b.locator(".info-pane")).toHaveCount(0);
  };
  await group("Kitchen");
  await group("Garden");
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Inbox/ }).click();
  await a.keyboard.press("Escape");
  await expect(a.locator(".composer")).toHaveCount(0);

  await threadIn("Who waters the roses?", "I did it on Monday", "And today?");
  await threadIn("Tomatoes are ready", "Take a basket");
  await b.locator(".chat-row", { hasText: "Kitchen" }).click();
  await threadIn("The oven is broken", "Someone comes on Friday");
  await send(b, "Dinner at seven");

  await expect(head("Kitchen").locator(".badge")).toHaveText("3", { timeout: 20_000 });
  await expect(head("Garden").locator(".badge")).toHaveText("5");
  const garden = inbox.locator(".inbox-group", { hasText: "Garden" });
  await expect(garden.locator(".thread-row")).toHaveCount(3);
  await expect(garden.locator(".thread-row").nth(1)).toContainText("Tomatoes are ready");
  await shot("i1");

  // The other list has every thread, read or not, a line for each under the name of its chat.
  await a.getByRole("tab", { name: "Recent" }).click();
  const recent = a.locator(".recent .thread-row");
  await expect(a.locator(".recent .inbox-head")).toHaveText([/Kitchen/, /Garden/], { timeout: 15_000 });
  await expect(recent).toHaveText([/The oven is broken/, /Tomatoes are ready/, /Who waters the roses/]);
  await expect(recent.first()).not.toContainText("Someone comes");
  await expect(recent.locator(".badge")).toHaveText(["1", "1", "2"]);
  await shot("i0");
  const find = a.getByPlaceholder("Find a thread or chat");
  await find.fill("garden rose");
  await expect(recent).toHaveText([/Who waters the roses/]);
  await find.fill("nothing like it");
  await expect(a.getByText("No such thread")).toBeVisible();
  await find.press("Escape");
  await expect(recent).toHaveCount(3);
  await find.press("ArrowDown");
  // Past the name of the next chat.
  await a.keyboard.press("j");
  await a.keyboard.press("j");
  await expect(recent.nth(1)).toBeFocused();
  await a.getByRole("tab", { name: "Unread" }).click();

  // Folding a chat is kept.
  await head("Garden").click();
  await expect(garden.locator(".thread-row")).toHaveCount(0);
  await a.waitForTimeout(800);
  await a.reload();
  await expect(head("Garden")).toHaveAttribute("aria-expanded", "false", { timeout: 20_000 });
  await head("Garden").click();
  // Once its threads are back, they're in the same order as before.
  await expect(garden.locator(".thread-row")).toHaveCount(3, { timeout: 15_000 });
  await expect(garden.locator(".thread-row")).toHaveText([/In the chat/, /Tomatoes are ready/, /Who waters the roses/], { timeout: 15_000 });

  // With the keyboard: down to the first thread and into it. What's open stays in its place, though it's read now.
  await head("Garden").focus();
  await a.keyboard.press("ArrowDown");
  await a.keyboard.press("j");
  const tomatoes = garden.locator(".thread-row", { hasText: "Tomatoes are ready" });
  await expect(tomatoes).toBeFocused();
  await a.keyboard.press("Enter");
  await expect(a.locator(".info-pane .message", { hasText: "Take a basket" })).toBeVisible({ timeout: 15_000 });
  await expect(tomatoes.locator(".badge")).toHaveCount(0, { timeout: 15_000 });
  await expect(tomatoes).toBeVisible();
  await shot("i2");

  // A click on the number reads one thread, or a whole chat, without opening it.
  const roses = garden.locator(".thread-row", { hasText: "Who waters" });
  await roses.locator(".badge").click();
  await expect(roses).toHaveCount(0, { timeout: 15_000 });
  await expect(a.locator(".info-pane")).toContainText("Take a basket");
  await head("Kitchen").locator(".badge").click();
  await expect(head("Kitchen")).toHaveCount(0, { timeout: 15_000 });
  await shot("i3");
});
