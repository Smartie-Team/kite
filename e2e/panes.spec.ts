import { expect, test, type Page } from "@playwright/test";
import { newPage, openMenuOf, send, signUp, uniqueName } from "./helpers";

const width = (p: Page, what: string) => p.locator(what).evaluate((el) => el.getBoundingClientRect().width);
async function pull(p: Page, name: string, by: number) {
  const box = (await p.getByRole("separator", { name }).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(x + by / 2, y, { steps: 4 });
  await p.mouse.move(x + by, y, { steps: 4 });
  await p.mouse.up();
}

test("the pane with a thread gets as wide as someone wants it, and stays so", async ({ browser }) => {
  const p = await newPage(browser, { viewport: { width: 1000, height: 760 } });
  await signUp(p, uniqueName("wim"));
  await p.getByRole("button", { name: /New message/ }).first().click();
  await p.locator(".row", { hasText: "New group" }).click();
  await p.getByRole("button", { name: "Skip" }).click();
  await p.getByLabel("Group name").fill("Tables");
  await p.getByRole("button", { name: "Create", exact: true }).click();
  await expect(p.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await send(p, "How did it go?");
  await openMenuOf(p, "How did it go?");
  await p.getByRole("menuitem", { name: "Reply in thread" }).click();
  await expect(p.locator(".info-pane .composer")).toBeVisible();
  await p.waitForTimeout(400);
  expect(await width(p, ".info-pane")).toBe(380);

  // Over the chat in a narrow window, where it may cover all of it but not the list.
  await pull(p, "Resize side panel", -120);
  expect(await width(p, ".info-pane")).toBeCloseTo(500, -1);
  await pull(p, "Resize side panel", -400);
  expect(await width(p, ".info-pane")).toBeCloseTo(640, -1);
  // Next to the chat in a wide one, which keeps enough room to read.
  await p.setViewportSize({ width: 1300, height: 760 });
  await pull(p, "Resize side panel", -600);
  expect(await width(p, ".center-pane")).toBeCloseTo(340, -1);
  expect(await width(p, ".info-pane")).toBeCloseTo(600, -1);
  await pull(p, "Resize side panel", 100);
  const wanted = await width(p, ".info-pane");
  expect(wanted).toBeCloseTo(500, -1);
  await p.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/pane-wide.png` });

  await p.reload();
  await p.locator(".chat-row", { hasText: "Tables" }).click({ timeout: 20_000 });
  await p.locator(".comments, .message").first().waitFor();
  if (!(await p.locator(".info-pane").count())) await p.locator(".chat-peer").first().click();
  await p.waitForTimeout(400);
  expect(await width(p, ".info-pane")).toBe(wanted);
  // The arrow keys do it too, and two clicks bring the usual width back.
  await p.getByRole("separator", { name: "Resize side panel" }).press("ArrowLeft");
  expect(await width(p, ".info-pane")).toBe(wanted + 16);
  await p.getByRole("separator", { name: "Resize side panel" }).dblclick();
  expect(await width(p, ".info-pane")).toBe(380);
  await pull(p, "Resize sidebar", 60);
  expect(await width(p, ".sidebar")).toBeCloseTo(420, -1);
});
