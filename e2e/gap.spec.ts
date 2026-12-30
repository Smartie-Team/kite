import { expect, test, type Page } from "@playwright/test";
import { message, newPage, signUp, uniqueName } from "./helpers";
import { World, type Person, type Room } from "./world";

/** So many messages at once that the server leaves some out of the news and Kite has to fetch the end of the chat again. */
async function start(page: Page): Promise<{ burst: (name: string, times?: number) => Promise<void> }> {
  const name = uniqueName("gail");
  await signUp(page, name);
  const world = await World.create("localhost:8008", name);
  const room: Room = await world.addRoom("Harbour");
  const [ann, bob] = world.others as [Person, Person];
  await world.say(room, ann, "Good morning");
  await page.locator(`.chat-row[data-id="${room.id}"]`).click({ timeout: 20_000 });
  await expect(message(page, "Good morning")).toBeInViewport({ timeout: 15_000 });
  let gate = Promise.resolve();
  let gaps = 0;
  await page.route(/\/sync(\?|$)/, async (route) => {
    if (route.request().method() === "OPTIONS") return route.continue();
    await gate;
    try {
      const response = await route.fetch({ timeout: 60_000 });
      const news = await response.json().catch(() => null) as { rooms?: { join?: Record<string, { timeline?: { limited?: boolean } }> } } | null;
      if (news?.rooms?.join?.[room.id]?.timeline?.limited) gaps++;
      await route.fulfill({ response });
    } catch { /* The page has gone, or gave up on the request. */ }
  });
  return {
    burst: async (text, times = 1) => {
      for (let t = 1; t <= times; t++) {
        const before = gaps;
        let open = () => {};
        gate = new Promise((r) => (open = r));
        // The first one ends the request that's waiting already.
        await world.say(room, bob, `${text} ${t}, the first`);
        await page.waitForTimeout(300);
        for (let i = 0; i < 60; i += 20) await Promise.all(Array.from({ length: 20 }, (_, k) => world.say(room, k % 2 ? ann : bob, `${text} ${t}, line ${i + k}`)));
        await world.say(room, ann, `${text} ${t}, the last`);
        open();
        await expect.poll(() => gaps, { message: "the server left something out" }).toBeGreaterThan(before);
      }
    },
  };
}

test("whoever is at the end of a chat stays there when a lot comes at once", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await newPage(browser, { serviceWorkers: "block" });
  const { burst } = await start(page);
  await burst("Once");
  await expect(message(page, "Once 1, the last")).toBeInViewport({ timeout: 10_000 });
  // The end of the chat takes long to fetch, and meanwhile there's the next gap.
  await page.route(/\/messages\?/, async (route) => (await new Promise((r) => setTimeout(r, 1500)), route.continue().catch(() => undefined)));
  await burst("Again", 3);
  await expect(message(page, "Again 3, the last")).toBeInViewport({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: /^Go to newest messages/ })).toHaveCount(0);
});

test("whoever reads further up stays there when a lot comes at once", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await newPage(browser, { serviceWorkers: "block" });
  const { burst } = await start(page);
  await burst("Once");
  await expect(message(page, "Once 1, the last")).toBeInViewport({ timeout: 10_000 });
  await page.locator(".chat .timeline").hover();
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -300);
  await page.waitForTimeout(700);
  const inView = () => page.locator(".chat .message").evaluateAll((all) => all.find((m) => m.getBoundingClientRect().top > 200)!.getAttribute("data-id")!);
  const id = await inView();
  const y = async () => Math.round((await page.locator(`.chat .message[data-id="${id}"]`).boundingBox())!.y);
  const before = await y();
  await burst("More");
  await page.waitForTimeout(1500);
  expect(Math.abs((await y()) - before)).toBeLessThan(3);
  await page.getByRole("button", { name: /^Go to newest messages/ }).click();
  await expect(message(page, "More 1, the last")).toBeInViewport({ timeout: 10_000 });
});
