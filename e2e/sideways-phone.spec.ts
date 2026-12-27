import { devices, expect, test } from "@playwright/test";
import { hold, message, newPage, signUp, startChat, uniqueName } from "./helpers";

const phone = devices["iPhone 15"];
test("a phone on its side still shows one screen at a time, and a tablet shows several", async ({ browser }) => {
  const [aName, bName] = [uniqueName("isa"), uniqueName("jon")];
  const [a, b] = [await newPage(browser, phone), await newPage(browser, phone)];
  await a.addInitScript(() => document.addEventListener("DOMContentLoaded", () => {
    document.documentElement.dataset.platform = "ios";
    // The camera of an iPhone Air on its side.
    if (innerWidth > innerHeight && innerHeight < 500) for (const p of ["--sal", "--sar"]) document.documentElement.style.setProperty(p, "68px");
  }));
  const shot = async (n: string) => process.env.SHOTS && (await a.waitForTimeout(600), await a.screenshot({ path: `${process.env.SHOTS}/${n}.png` }));
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await b.locator(".composer textarea").fill("Which way up do you hold it?");
  await b.getByRole("button", { name: "Send", exact: true }).click();
  await expect(message(a, "Which way up")).toBeVisible({ timeout: 15_000 });

  // iPhone Air: 420 by 912 points.
  await a.setViewportSize({ width: 912, height: 420 });
  await a.evaluate(() => ["--sal", "--sar"].forEach((p) => document.documentElement.style.setProperty(p, "68px")));
  await expect(a.locator(".desktop")).toHaveCount(0);
  await expect(message(a, "Which way up")).toBeInViewport();
  const inside = async (s: string) => {
    await expect.poll(async () => (await a.locator(s).last().boundingBox())!.x, { message: s }).toBeGreaterThanOrEqual(68);
    const r = (await a.locator(s).last().boundingBox())!;
    expect(r.x + r.width, s).toBeLessThanOrEqual(912 - 68);
  };
  for (const s of [".screen .chat-header", ".screen .bubble", ".screen .composer"]) await inside(s);
  await shot("s1");
  await a.goBack();
  await expect(a.locator(".chat-row")).toBeInViewport();
  await inside(".chat-row");
  await shot("s2");
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Settings/ }).click();
  await shot("s3");
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Chats/ }).click();
  await a.locator(".chat-row").click();
  await a.locator(".composer textarea").fill("Half a thought");

  // iPhone Duo: folded, unfolded upright and unfolded on its side. Folding keeps the chat and what's being written.
  await a.evaluate(() => ["--sal", "--sar"].forEach((p) => document.documentElement.style.removeProperty(p)));
  const text = a.locator(".composer textarea");
  for (const [n, width, height, split] of [["d1", 466, 678, false], ["d2", 669, 951, false], ["d3", 951, 669, true], ["d4", 466, 678, false], ["d5", 951, 669, true]] as const) {
    await a.setViewportSize({ width, height });
    await expect(a.locator(".desktop")).toHaveCount(split ? 1 : 0);
    await expect(message(a, "Which way up")).toBeInViewport();
    await expect(text).toHaveValue("Half a thought");
    await shot(n);
  }
  // A thread takes the place of its chat, next to the list. Folded, it's the screen on top.
  await a.evaluate(() => document.documentElement.removeAttribute("data-menu"));
  await hold(message(a, "Which way up").locator(".bubble"), 600);
  await a.getByRole("menuitem", { name: "Reply in thread" }).click();
  const pane = a.locator(".info-pane");
  await expect(pane).toBeVisible();
  await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(Math.round((await a.locator(".center-pane").boundingBox())!.width));
  await shot("d6");
  await a.setViewportSize({ width: 466, height: 678 });
  await expect(a.locator(".screen").last()).toContainText("Which way up");
  await expect(a.locator(".screen")).toHaveCount(2);
  await a.goBack();
  await expect(a.locator(".screen")).toHaveCount(1);

  // iPad Air, both ways up.
  for (const [n, width, height] of [["s4", 820, 1180], ["s5", 1180, 820]] as const) {
    await a.setViewportSize({ width, height });
    await expect(a.locator(".desktop .sidebar .chat-row")).toBeVisible();
    await expect(a.locator(".desktop .composer")).toBeVisible();
    await shot(n);
  }
});
