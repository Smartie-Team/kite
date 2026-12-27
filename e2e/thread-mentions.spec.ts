import { expect, test } from "@playwright/test";
import { message, newPage, openMenuOf, send, signUp, uniqueName } from "./helpers";

test("a mention in a thread shows in every list, also when it came while the app was closed", async ({ browser }) => {
  test.setTimeout(150_000);
  const [aName, bName] = [uniqueName("iris"), uniqueName("hugo")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await b.getByRole("button", { name: /New message/ }).first().click();
  await b.locator(".row", { hasText: "New group" }).click();
  await b.locator(".people-picker input").fill(`@${aName}:localhost`);
  await b.locator(".people-picker .row", { hasText: aName }).first().click();
  await b.getByRole("button", { name: "Next" }).click();
  await b.getByLabel("Group name").fill("Boathouse");
  await b.getByRole("button", { name: "Create", exact: true }).click();
  await expect(b.locator(".chat-header")).toContainText("Boathouse", { timeout: 15_000 });
  const chat = a.locator(".chat-row", { hasText: "Boathouse" });
  await chat.click({ timeout: 15_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(a.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await send(b, "Hello there");
  await expect(message(a, "Hello there")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(800);

  // The app is closed. In an encrypted chat the server can't say that one of these mentions someone.
  await a.goto("about:blank");
  const thread = async (first: string, reply: string, mention: boolean) => {
    await send(b, first);
    await openMenuOf(b, first);
    await b.getByRole("menuitem", { name: "Reply in thread" }).click();
    const box = b.locator(".info-pane .composer textarea");
    if (mention) {
      await box.pressSequentially(`@${aName.slice(0, 6)}`);
      await b.locator(".suggestions [role=option]", { hasText: aName }).first().click();
    }
    await box.pressSequentially(reply);
    await box.press("Enter");
    await expect(message(b, reply).getByRole("img", { name: "Sent" })).toBeVisible();
    await b.locator(".info-pane").getByRole("button", { name: "Back" }).click();
    await expect(b.locator(".info-pane")).toHaveCount(0);
  };
  await thread("The oars are gone", "can you look for them", true);
  await thread("Paint for the hull", "blue or green", false);
  await a.goto("/");

  const at = { name: "You were mentioned" };
  await expect(chat.getByRole("img", at)).toBeVisible({ timeout: 20_000 });
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Inbox/ }).click();
  const unread = a.locator(".inbox:not(.recent)");
  const oars = (list = unread) => list.locator(".thread-row", { hasText: "The oars are gone" });
  await expect(oars().getByRole("img", at)).toBeVisible({ timeout: 15_000 });
  await expect(unread.getByRole("img", at)).toHaveCount(1);
  // Folded away, the name of the chat says it.
  const head = unread.locator(".inbox-head", { hasText: "Boathouse" });
  await head.click();
  await expect(oars()).toHaveCount(0);
  await expect(head.getByRole("img", at)).toBeVisible();
  await head.click();
  if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/at-unread.png` });

  await a.getByRole("tab", { name: "Recent" }).click();
  const recent = a.locator(".recent");
  await expect(oars(recent).getByRole("img", at)).toBeVisible();
  await expect(recent.getByRole("img", at)).toHaveCount(1);
  if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/at-recent.png` });

  // Once it's read, it's gone everywhere, although the other thread is still unread.
  await oars(recent).click();
  await expect(a.locator(".info-pane .message", { hasText: "can you look" })).toBeVisible({ timeout: 15_000 });
  await expect(recent.getByRole("img", at)).toHaveCount(0, { timeout: 15_000 });
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Chats/ }).click();
  await expect(chat.locator(".thread-badge")).toBeVisible();
  await expect(chat.getByRole("img", at)).toHaveCount(0);
});
