import { devices, expect, test } from "@playwright/test";
import { newPage, signUp, startChat, uniqueName } from "./helpers";

test("the new message sheet drags away, explains spaces, and puts a channel in one", async ({ browser }) => {
  const phone = devices["iPhone 15"];
  const [aName, bName] = [uniqueName("nora"), uniqueName("otto")];
  const [a, b] = [await newPage(browser, phone), await newPage(browser, phone)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await a.goBack();
  const shot = async (n: string) => process.env.SHOTS && (await a.waitForTimeout(500), await a.screenshot({ path: `${process.env.SHOTS}/${n}.png` }));
  const sheet = a.locator(".sheet");
  const open = () => a.getByRole("button", { name: /New message/ }).first().click();

  await open();
  await expect(sheet.locator(".row", { hasText: bName })).toBeVisible();
  // The keyboard waits until someone wants to search.
  await expect(sheet.locator("input")).not.toBeFocused();
  await shot("s1");
  await a.waitForTimeout(400);
  const pull = (dy: number) => a.evaluate(async (dy) => {
    const el = document.querySelector(".sheet-head h2")!;
    const fire = (type: string, y: number) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      const t = [{ clientX: 200, clientY: y }];
      Object.assign(e, { touches: type === "touchend" ? [] : t, changedTouches: t });
      el.dispatchEvent(e);
    };
    fire("touchstart", 90);
    for (let i = 1; i <= 10; i++) (fire("touchmove", 90 + (dy * i) / 10), await new Promise((r) => setTimeout(r, 16)));
    await new Promise((r) => setTimeout(r, 150));
    fire("touchend", 90 + dy);
  }, dy);
  await pull(120);
  await a.waitForTimeout(500);
  await expect(sheet).toHaveCount(1);
  await expect(sheet).toHaveCSS("transform", /none|matrix\(1, 0, 0, 1, 0, 0\)/);
  await pull(450);
  await expect(sheet).toHaveCount(0);

  await open();
  await a.getByRole("button", { name: /What are groups/ }).click();
  await expect(sheet).toContainText("A space holds groups and channels");
  // Nothing that explains something may be cut off.
  const cut = () => sheet.locator(".row-title, .row-sub").evaluateAll((all) => all.filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
  expect(await cut()).toEqual([]);
  await shot("s2");
  await a.getByRole("button", { name: "Back", exact: true }).last().click();
  await sheet.locator(".row", { hasText: "New channel" }).click();
  await expect(sheet).toContainText("Only admins post");
  await shot("s3");
  await a.getByRole("button", { name: "Back", exact: true }).last().click();

  await sheet.locator(".row", { hasText: "New space" }).click();
  await a.getByRole("button", { name: "Create a space" }).click();
  await a.getByLabel("Space name").fill("Village");
  await shot("s4");
  await a.getByRole("button", { name: "Next" }).click();
  await sheet.locator(".people-picker .row", { hasText: bName }).click();
  await shot("s5");
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await expect(sheet).toHaveCount(0, { timeout: 15_000 });
  // A channel made inside the space is open to its members, who find it there and choose to join.
  await a.getByRole("tab", { name: /Village/ }).click({ button: "right" });
  await a.getByRole("menuitem", { name: "Space info" }).or(a.locator(".menu button", { hasText: "Space info" })).first().click();
  await a.locator(".row", { hasText: "Create a chat here" }).click();
  await a.locator(".menu button", { hasText: "New channel" }).click();
  await a.getByRole("button", { name: "Create a channel" }).click();
  await a.getByLabel("Channel name").fill("Village news");
  await expect(sheet.locator(".row", { hasText: "Space members" })).toHaveAttribute("aria-pressed", "true");
  await shot("s6");
  await a.getByRole("button", { name: "Next" }).click();
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await expect(a.locator(".chat-header")).toContainText("Village news", { timeout: 15_000 });

  // Any new group can go into a space too, and leave it again before it's made.
  await a.goBack();
  await a.getByRole("tab", { name: "All" }).first().click();
  await open();
  await sheet.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: "Skip" }).click();
  await a.getByLabel("Group name").fill("Village market");
  await expect(sheet.locator(".row", { hasText: "Space members" })).toHaveCount(0);
  await sheet.locator(".row", { hasText: "Space" }).first().click();
  await a.getByRole("menuitem", { name: "Village" }).click();
  await expect(sheet.locator(".row", { hasText: "Space members" })).toHaveAttribute("aria-pressed", "true");
  await shot("s7");
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await expect(a.locator(".chat-header")).toContainText("Village market", { timeout: 15_000 });
  await a.goBack();
  await a.getByRole("tab", { name: /Village/ }).click();
  await expect(a.locator(".chat-row:visible", { hasText: "Village market" })).toBeVisible();

  await b.goBack();
  await b.locator(".chat-row:visible", { hasText: "Village" }).click({ timeout: 20_000 });
  await b.getByRole("button", { name: /^Join/ }).click();
  // Joining lands on the space's tab, not in an empty chat.
  await b.getByRole("button", { name: /browse and manage/ }).click({ timeout: 20_000 });
  const news = b.locator(".row", { hasText: "Village news" });
  await news.getByRole("button", { name: "Join" }).click({ timeout: 20_000 });
  await expect(b.locator(".chat-header")).toContainText("Village news", { timeout: 20_000 });
  await expect(b.locator(".composer textarea")).toHaveCount(0);
});
