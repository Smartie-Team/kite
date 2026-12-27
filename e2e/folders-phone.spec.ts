import { expect, test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";

test("folders and spaces move by their handles, and the tabs follow on every device", async ({ browser }) => {
  const a = await newPage(browser);
  a.setDefaultTimeout(12_000);
  await a.addInitScript(() => document.addEventListener("DOMContentLoaded", () => (document.documentElement.dataset.platform = "ios")));
  const name = uniqueName("oda");
  await signUp(a, name);
  await a.getByRole("button", { name: /New message/ }).first().click();
  const sheet = a.locator(".modal-host");
  await sheet.locator(".row", { hasText: "New space" }).click();
  await a.getByRole("button", { name: "Create a space" }).click();
  await a.getByLabel("Space name").fill("Village");
  await a.getByRole("button", { name: "Next" }).click();
  await a.getByRole("button", { name: /^(Create|Skip)$/ }).click();
  await expect(sheet).toHaveCount(0, { timeout: 15_000 });

  const sections = a.getByRole("navigation", { name: "Sections" });
  await sections.getByRole("button", { name: /Settings/ }).click();
  await a.getByRole("button", { name: /Chat folders/ }).click();
  // A space is a tab too, so it's in the list from the start. Alone, it has nowhere to go.
  const rows = a.locator(".sort-row .row-title");
  await expect(rows).toHaveText(["Village"]);
  await expect(a.locator("[data-grip]")).toHaveCount(0);
  await a.locator(".row", { hasText: "Unread" }).getByRole("button", { name: "Add" }).click();
  await expect(rows).toHaveText(["Unread", "Village"]);
  await a.getByRole("button", { name: "Create a folder" }).click();
  await sheet.getByRole("textbox").first().fill("Crowds");
  await sheet.getByRole("switch", { name: "Groups" }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(rows).toHaveText(["Unread", "Crowds", "Village"]);

  // The row follows the finger, the others make room, and the list changes only once it's let go.
  const grip = (await a.getByRole("button", { name: "Move Village" }).boundingBox())!;
  const top = (await a.locator(".sort-row").first().boundingBox())!;
  const x = grip.x + grip.width / 2;
  await a.mouse.move(x, grip.y + grip.height / 2);
  await a.mouse.down();
  await a.mouse.move(x - 60, grip.y - 20, { steps: 4 });
  await a.mouse.move(x - 60, top.y - 200, { steps: 8 });
  const village = a.locator(".sort-row", { hasText: "Village" });
  await expect.poll(async () => Math.round((await village.boundingBox())!.y - top.y)).toBe(0);
  await expect.poll(async () => Math.round((await a.locator(".sort-row", { hasText: "Unread" }).boundingBox())!.y - top.y)).toBe(Math.round(top.height));
  if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/f1.png` });
  await expect(rows).toHaveText(["Unread", "Crowds", "Village"]);
  await a.mouse.up();
  await expect(rows).toHaveText(["Village", "Unread", "Crowds"]);
  await expect(a.locator(".sort-row[style*=translate]")).toHaveCount(0);
  await expect(a.locator(".screen .page-title, .screen h2").first()).toContainText("Chat folders");

  // The arrow keys do the same.
  await a.getByRole("button", { name: "Move Unread" }).press("ArrowDown");
  await expect(rows).toHaveText(["Village", "Crowds", "Unread"]);
  if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/f2.png` });

  await a.goBack();
  await sections.getByRole("button", { name: /Chats/ }).click();
  const tabs = a.locator(".folder-tabs [role=tab]");
  await expect(tabs).toHaveText([/All/, /Village/, /Crowds/, /Unread/]);
  await a.reload();
  await expect(tabs).toHaveText([/All/, /Village/, /Crowds/, /Unread/], { timeout: 20_000 });

  // Changing a folder keeps the order, and holding a tab leads to it.
  await tabs.filter({ hasText: "Crowds" }).click({ button: "right" });
  await a.getByRole("menuitem", { name: "Edit folder" }).click();
  await sheet.getByRole("textbox").first().fill("Groups");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(tabs).toHaveText([/All/, /Village/, /Groups/, /Unread/]);
  await tabs.filter({ hasText: "Groups" }).click({ button: "right" });
  await a.getByRole("menuitem", { name: "Change order" }).click();
  await expect(rows).toHaveText(["Village", "Groups", "Unread"]);
});

test("the search gives up the keyboard when a chat opens over it, and keeps the list in its place", async ({ browser }) => {
  const a = await newPage(browser);
  await signUp(a, uniqueName("ilo"));
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: "Skip" }).click();
  await a.getByLabel("Group name").fill("Lanterns");
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await expect(a.locator(".chat-header", { hasText: "Lanterns" })).toBeVisible({ timeout: 15_000 });
  await a.locator(".back-btn").first().click();
  await expect(a.locator(".screen")).toHaveCount(0);

  const search = a.locator(".chat-list-pane .list-search input");
  await a.locator(".chat-list .chat-row", { hasText: "Lanterns" }).evaluate((el) => ((el as HTMLElement).dataset.same = "yes"));
  await search.click();
  await search.fill("lant");
  await expect(search).toBeFocused();
  await a.locator(".global-search .chat-row, .global-search .row", { hasText: "Lanterns" }).first().click();
  await expect(a.locator(".chat-header", { hasText: "Lanterns" })).toBeVisible();
  await expect(search).not.toBeFocused();
  await a.locator(".back-btn").first().click();
  await expect(a.locator(".screen")).toHaveCount(0);
  if (await a.getByRole("button", { name: "Cancel" }).isVisible()) await a.getByRole("button", { name: "Cancel" }).click();
  await expect(a.locator(".chat-list .chat-row[data-same]")).toBeVisible();
});
