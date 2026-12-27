import { expect, test, type Page } from "@playwright/test";
import { message, newPage, signUp, startChat, uniqueName, openMenuOf } from "./helpers";

const write = async (p: Page, text: string) => {
  await p.locator(".composer textarea").last().fill(text);
  await p.getByRole("button", { name: "Send", exact: true }).last().click();
  await expect(message(p, text)).toBeVisible();
};

test("a reaction can be taken back after a restart, when its message is older than what the device keeps", async ({ browser }) => {
  test.setTimeout(180_000);
  const [aName, bName] = [uniqueName("ivy"), uniqueName("jon")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await write(a, "React to me");
  for (let i = 0; i < 56; i++) await write(a, `Filler ${i}`);
  await expect(message(b, "Filler 55")).toBeVisible({ timeout: 15_000 });
  const up = async () => {
    await expect(async () => {
      await a.locator(".chat .timeline").evaluate((el) => (el.scrollTop = -el.scrollHeight));
      await expect(message(a, "React to me")).toBeInViewport({ timeout: 700 });
    }).toPass({ timeout: 20_000 });
  };
  await up();
  const heart = message(a, "React to me").locator(".reaction");
  await message(a, "React to me").locator(".bubble").dblclick();
  await expect(message(b, "React to me").locator(".reaction")).toHaveCount(1, { timeout: 15_000 });
  await a.waitForTimeout(800);

  await a.reload();
  await expect(a.locator(".chat .message").first()).toBeVisible({ timeout: 25_000 });
  await up();
  await expect(heart).toHaveCount(1, { timeout: 15_000 });
  await a.waitForTimeout(3000);
  await heart.click();
  await expect(message(b, "React to me").locator(".reaction")).toHaveCount(0, { timeout: 15_000 });
  await expect(heart).toHaveCount(0, { timeout: 5000 });
  await message(a, "React to me").locator(".bubble").dblclick();
  await expect(heart).toHaveCount(1);
  await expect(message(b, "React to me").locator(".reaction")).toHaveCount(1, { timeout: 15_000 });
  await heart.click();
  await expect(heart).toHaveCount(0, { timeout: 5000 });

  // It doesn't come back with the next start either.
  await a.reload();
  await expect(a.locator(".chat .message").first()).toBeVisible({ timeout: 25_000 });
  await up();
  await a.waitForTimeout(1500);
  await expect(heart).toHaveCount(0);
});

test("a reply in a thread moves its chat to the top", async ({ browser }) => {
  const [aName, bName] = [uniqueName("kay"), uniqueName("leo")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await write(a, "Start of a thread");
  await expect(message(b, "Start of a thread")).toBeVisible({ timeout: 15_000 });
  await a.locator(".back-btn").first().click();
  await a.locator(".tab-bar").getByText("Settings").click();
  await a.locator(".row", { hasText: "Saved Messages" }).click();
  await expect(a.locator(".chat-header", { hasText: "Saved Messages" })).toBeVisible({ timeout: 15_000 });
  await write(a, "Something newer");
  await a.locator(".back-btn").first().click();
  await a.locator(".tab-bar").getByText("Chats", { exact: true }).click();
  await expect(a.locator(".chat-row").first()).toContainText("Saved Messages");

  await openMenuOf(b, "Start of a thread");
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  await write(b, "Only in the thread");
  const first = a.locator(".chat-row").first();
  await expect(first).toContainText(bName, { timeout: 15_000 });
  await expect(first).toContainText("Only in the thread");
  await expect(first.locator(".preview-thread")).toBeVisible();
});
