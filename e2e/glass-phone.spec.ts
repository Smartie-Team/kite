import { devices, expect, test } from "@playwright/test";
import { hold, message, newPage, signUp, startChat, uniqueName } from "./helpers";
import { fadedGlass, watchGlass } from "./glass";

test("glass stays blurred while menus, dialogs and pages come and go", async ({ browser }) => {
  const [a, b] = [await newPage(browser, devices["iPhone 15"]), await newPage(browser, devices["iPhone 15"])];
  await watchGlass(a, "ios");
  const [aName, bName] = [uniqueName("gus"), uniqueName("lea")];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  const rest = () => a.waitForTimeout(500);
  const back = async () => (await a.goBack(), await rest());
  const away = async (x: number, y: number) => (await a.mouse.click(x, y), await expect(a.locator(".menu")).toHaveCount(0), await rest());
  const send = async (text: string) => {
    await a.locator(".composer textarea").last().fill(text);
    await a.getByRole("button", { name: "Send", exact: true }).last().click();
    await expect(message(a, text)).toBeVisible();
    await rest();
  };
  await send("Behind the glass");

  await a.getByRole("button", { name: "More" }).first().click();
  await expect(a.locator(".menu")).toBeVisible();
  await rest();
  await away(30, 500);
  await a.getByRole("button", { name: "Attach" }).click();
  await expect(a.locator(".menu")).toBeVisible();
  await rest();
  await away(370, 90);
  await hold(message(a, "Behind the glass").locator(".bubble"), 600);
  await rest();
  await a.getByRole("menuitem", { name: "Reply in thread" }).click();
  await rest();
  await send("In the thread");
  await a.getByRole("button", { name: "Thread options" }).click();
  await rest();
  await a.getByRole("menuitem", { name: "Name thread" }).click();
  await rest();
  await a.getByRole("button", { name: "Cancel" }).click();
  await rest();
  await a.getByRole("button", { name: "Mark as done" }).click();
  await rest();
  await back();
  await a.locator(".chat-peer").click();
  await rest();
  await back();
  await back();
  for (const tab of ["Contacts", "Calls", "Inbox", "Settings", "Chats"]) {
    await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: new RegExp(tab) }).click();
    await rest();
  }
  await hold(a.locator(".chat-row").first(), 600);
  await rest();
  await a.getByRole("menuitem", { name: "Archive" }).click();
  await rest();
  expect(await fadedGlass(a)).toEqual([]);
});
