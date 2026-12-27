import { devices, expect, test } from "@playwright/test";
import { hold, message, newPage, signUp, startChat, uniqueName } from "./helpers";

test("threads have their own tab, with what's unread and where it was said", async ({ browser }) => {
  const phone = devices["iPhone 15"];
  const [aName, bName] = [uniqueName("pia"), uniqueName("remy")];
  const [a, b] = [await newPage(browser, phone), await newPage(browser, phone)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  const shot = async (n: string) => process.env.SHOTS && (await a.waitForTimeout(500), await a.screenshot({ path: `${process.env.SHOTS}/${n}.png` }));
  const tap = async (p: typeof a, text: string) => (await p.locator(".composer textarea").last().fill(text), await p.getByRole("button", { name: "Send", exact: true }).last().click());
  const tabs = a.getByRole("navigation", { name: "Sections" });

  await a.goBack();
  await tabs.getByRole("button", { name: /Inbox/ }).click();
  await expect(a.getByText("You've read everything")).toBeVisible();
  await a.getByRole("tab", { name: "Recent" }).click();
  await expect(a.getByText("No threads yet")).toBeVisible({ timeout: 15_000 });
  await tabs.getByRole("button", { name: /Chats/ }).click();
  await a.locator(".chat-row:visible", { hasText: bName }).click();

  await tap(a, "Where do we meet on Saturday?");
  await tap(b, "By the way, the train was late");
  await hold(message(b, "Where do we meet").locator(".bubble"), 600);
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  await tap(b, "At the north gate");
  await a.goBack();
  await expect(tabs.getByRole("button", { name: /Inbox/ }).locator(".badge")).toHaveText("1", { timeout: 15_000 });
  // The chat itself has nothing unread, and says so: only the threads mark is there.
  const chatRow = a.locator(".chat-row:visible", { hasText: bName });
  await expect(chatRow.locator(".thread-badge")).toContainText("1");
  await expect(chatRow.locator(".badge:not(.thread-badge)")).toHaveCount(0);
  await shot("t0");
  await chatRow.click();
  await expect(a.locator(".comments .thread-badge")).toContainText("1");
  await expect(a.locator(".to-thread")).toBeVisible();
  await shot("t3");
  await a.goBack();
  await tap(b, "Bring a coat");
  await b.goBack();
  await expect(b.locator("[data-leaving]")).toHaveCount(0);
  await tap(b, "And in the chat itself");
  await expect(chatRow.locator(".thread-badge")).toContainText("2", { timeout: 15_000 });
  await expect(chatRow.locator(".badge:not(.thread-badge)")).toHaveText("1");
  await shot("t4");
  await tabs.getByRole("button", { name: /Inbox/ }).click();
  // The other list stays in memory, out of sight.
  const row = a.locator(".thread-row:visible");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Where do we meet on Saturday?");
  await expect(row.locator(".badge")).toHaveText("2");
  await shot("t1");

  // The thread opens right on top of the list, and reading it clears the count.
  await row.click();
  await expect(a.locator(".message", { hasText: "At the north gate" })).toBeVisible({ timeout: 15_000 });
  await expect(a.locator(".chat-peer b").last()).toHaveText("Where do we meet on Saturday?");
  await tap(a, "See you there");
  await shot("t2");
  await a.waitForTimeout(500);
  await a.goBack();
  await expect(row.locator(".badge")).toHaveCount(0, { timeout: 15_000 });
  await a.getByRole("tab", { name: "Unread" }).click();
  await expect(row).toHaveCount(0);
  await a.getByRole("tab", { name: "Recent" }).click();
  await expect(a.locator(".recent .inbox-head")).toContainText(bName);
  await expect(row).toContainText("Where do we meet on Saturday?");
  await shot("t7");

  // From the thread to the message in its chat, and to the chat's own list of threads.
  await row.click();
  await a.getByRole("button", { name: "Show in chat" }).click();
  await expect(a.locator(".message", { hasText: "the train was late" })).toBeVisible({ timeout: 15_000 });
  await a.getByRole("button", { name: "More" }).first().click();
  await a.getByRole("menuitem", { name: "Threads" }).click();
  await expect(a.locator(".screen .page-title h2").last()).toHaveText(bName);
  await shot("t8");
  await expect(a.locator(".screen .thread-row")).toContainText("See you there");

  // A tab nobody needs can go, and come back.
  await a.goBack();
  await a.goBack();
  const calls = tabs.getByRole("button", { name: "Calls" });
  await hold(calls, 600);
  await a.getByRole("menuitem", { name: "Hide Calls" }).click();
  await expect(calls).toHaveCount(0);
  await shot("t5");
  await a.reload();
  await expect(tabs.getByRole("button", { name: /Chats/ })).toBeVisible({ timeout: 20_000 });
  await expect(calls).toHaveCount(0);
  await tabs.getByRole("button", { name: /Settings/ }).click();
  await a.locator(".row", { hasText: "Appearance" }).click();
  await a.getByRole("switch", { name: "Calls" }).click();
  await shot("t6");
  await a.goBack();
  await expect(calls).toBeVisible();
});
