import { expect, test } from "@playwright/test";
import { message, newPage, send, signUp, uniqueName } from "./helpers";

test("the first message in a new group goes out, however soon it's written", async ({ browser }) => {
  const a = await newPage(browser);
  await signUp(a, uniqueName("first"));
  for (let i = 0; i < 6; i++) {
    await a.getByRole("button", { name: /New message/ }).first().click();
    await a.locator(".row", { hasText: "New group" }).click();
    await a.getByRole("button", { name: "Skip" }).click();
    await a.getByLabel("Group name").fill(`Quick ${i}`);
    await a.getByRole("button", { name: "Create", exact: true }).click();
    await expect(a.locator(".chat-peer", { hasText: `Quick ${i}` })).toBeVisible({ timeout: 20_000 });
    await send(a, `First in ${i}`);
    await expect(message(a, `First in ${i}`).getByRole("img", { name: "Sent" })).toBeVisible({ timeout: 15_000 });
    await expect(a.getByText("Not sent")).toHaveCount(0);
  }
});
