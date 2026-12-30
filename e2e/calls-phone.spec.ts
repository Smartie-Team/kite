import { expect, test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { asIphone } from "./ios";

type Asked = [string, Record<string, unknown>][];

test("a call made on the iPhone never shows on the system's call screen, which would keep the sound for itself", async ({ browser }) => {
  const a = await newPage(browser);
  await asIphone(a);
  await signUp(a, uniqueName("olga"));
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: /Next|Skip/ }).click();
  await a.getByLabel("Group name").fill("Harbour");
  await a.getByRole("button", { name: "Create" }).click();
  await expect(a.locator(".chat-header:visible")).toContainText("Harbour", { timeout: 15_000 });
  await a.getByRole("button", { name: "Start group call" }).click();
  await expect(a.locator(".group-call")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(3000);
  expect((await a.evaluate(() => (window as unknown as { asked: Asked }).asked)).filter(([name]) => name.startsWith("call"))).toEqual([]);
});
