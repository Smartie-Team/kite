import { expect, test } from "@playwright/test";
import { newPage, openMenuOf, send, signUp, startChat, uniqueName } from "./helpers";
import { fadedGlass, watchGlass } from "./glass";

test("glass stays blurred in the Mac layout too", async ({ browser }) => {
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await watchGlass(a, "mac");
  const [aName, bName] = [uniqueName("gus"), uniqueName("lea")];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  const rest = () => a.waitForTimeout(500);
  const esc = async () => (await a.keyboard.press("Escape"), await rest());
  await send(a, "Behind the glass");
  await openMenuOf(a, "Behind the glass");
  await rest();
  await a.getByRole("menuitem", { name: "Reply in thread" }).click();
  await rest();
  await send(a, "In the thread");
  await rest();
  await a.getByRole("button", { name: "Thread options" }).click();
  await rest();
  await a.getByRole("menuitem", { name: "Name thread" }).click();
  await rest();
  await a.getByRole("button", { name: "Cancel" }).click();
  await rest();
  await esc();
  await a.locator(".chat-peer").first().click();
  await rest();
  await esc();
  await a.getByRole("button", { name: "Attach" }).click();
  await rest();
  await esc();
  await a.locator(".chat-row").first().click({ button: "right" });
  await rest();
  await a.getByRole("menuitem", { name: "Preview" }).click();
  await rest();
  await esc();
  for (const tab of ["Contacts", "Calls", "Inbox", "Settings", "Chats"]) {
    await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: new RegExp(tab) }).click();
    await rest();
  }
  expect(await fadedGlass(a)).toEqual([]);
});
