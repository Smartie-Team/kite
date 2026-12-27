import { expect, test } from "@playwright/test";
import { message, newPage, send, signUp, uniqueName } from "./helpers";

test("the @ button leads to a new mention and goes once it was seen", async ({ browser }) => {
  const [aName, bName] = [uniqueName("moss"), uniqueName("fern")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.locator(".people-picker input").fill(`@${bName}:localhost`);
  await a.locator(".people-picker .row", { hasText: bName }).first().click();
  await a.getByRole("button", { name: "Next" }).click();
  await a.getByLabel("Group name").fill("Allotment");
  await a.getByRole("button", { name: "Create" }).click();
  const row = b.locator(".chat-row", { hasText: "Allotment" });
  await row.click({ timeout: 20_000 });
  await b.getByRole("button", { name: /^Join/ }).click();
  await expect(b.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await send(a, "Welcome");
  await expect(message(b, "Welcome")).toBeVisible({ timeout: 15_000 });
  await b.waitForTimeout(800);
  const button = b.getByRole("button", { name: /new mention/ });
  const talk = async (from: number, to: number) => { for (let i = from; i < to; i++) await send(a, `Line ${i}.\nAnd one more.\nAnd another.`); };
  const mention = async (text: string) => {
    const box = a.locator(".composer textarea");
    await box.pressSequentially(`@${bName.slice(0, 6)}`);
    await a.locator(".suggestions [role=option]", { hasText: bName }).first().click();
    await box.pressSequentially(text);
    await box.press("Enter");
  };

  // Away from the chat. The mention is further down than what shows first.
  await b.keyboard.press("Escape");
  await expect(b.locator(".composer")).toHaveCount(0);
  await talk(0, 12);
  await mention("water the beans");
  await talk(12, 24);
  await expect(row).toContainText("Line 23", { timeout: 20_000 });
  await row.click();
  await expect(button).toHaveAccessibleName("Go to 1 new mention", { timeout: 10_000 });
  await expect(message(b, "water the beans")).not.toBeInViewport();
  await button.click();
  await expect(message(b, "water the beans")).toBeInViewport();
  await expect(button).toHaveCount(0);

  // One arrives while reading further up.
  await mention("and the peas");
  await expect(button).toBeVisible({ timeout: 15_000 });
  await b.getByRole("button", { name: /newest messages/ }).click();
  await expect(message(b, "and the peas")).toBeInViewport();
  await expect(button).toHaveCount(0);
});
