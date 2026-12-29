import { expect, test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { asIphone } from "./ios";

test("the title of the chat list moves while Kite waits for the network, and rests again", async ({ browser }) => {
  const a = await newPage(browser);
  await asIphone(a);
  await signUp(a, uniqueName("vera"));
  const title = a.locator(".chat-list-pane:visible .list-header h1");
  await expect(title).toHaveText("Chats");
  await a.context().setOffline(true);
  await expect(title).toHaveText("Waiting for network...", { timeout: 40_000 });
  expect(await title.locator(".list-dots i").evaluateAll((all) => all.map((i) => i.getAnimations().length))).toEqual([1, 1, 1]);
  if (process.env.SHOTS) for (const i of [0, 1, 2]) await a.waitForTimeout(250), await a.screenshot({ path: `${process.env.SHOTS}/title${i}.png`, clip: { x: 0, y: 0, width: 390, height: 110 } });
  await a.context().setOffline(false);
  await expect(title).toHaveText("Chats", { timeout: 40_000 });
  await expect(title.locator(".list-dots")).toHaveCount(0);
});
