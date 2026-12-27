import { expect, test } from "@playwright/test";
import { message, newPage, send, signUp, startChat, uniqueName } from "./helpers";

/**
 * What iOS does when it ends WebKit's network process: the connections are dead, and each gets a "close" event. In
 * recover.spec.ts there is no such event, and Kite has to start again.
 */
test("when the device closes the databases and says so, Kite goes on without starting again", async ({ browser }) => {
  const [aName, bName] = [uniqueName("ines"), uniqueName("otto")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await a.addInitScript(() => {
    const { open } = IDBFactory.prototype;
    const { close } = IDBDatabase.prototype;
    const all: IDBDatabase[] = [];
    IDBFactory.prototype.open = function (...args) {
      const req = open.apply(this, args);
      req.addEventListener("success", () => all.push(req.result));
      return req;
    };
    Object.assign(window, { closeAll: () => all.splice(0).map((d) => (close.call(d), d.dispatchEvent(new Event("close")))).length });
  });
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await send(b, "Before");
  await expect(message(a, "Before")).toBeVisible({ timeout: 15_000 });
  await a.evaluate(() => Object.assign(window, { samePage: true }));
  // Twice, because the new connections may go the same way.
  for (const n of [1, 2]) {
    expect(await a.evaluate(() => (window as unknown as { closeAll(): number }).closeAll())).toBeGreaterThan(1);
    await send(b, `After ${n}`);
    await expect(message(a, `After ${n}`)).toBeVisible({ timeout: 15_000 });
    await send(a, `Heard ${n}`);
    await expect(message(b, `Heard ${n}`)).toBeVisible({ timeout: 15_000 });
  }
  await expect(a.locator(".undecryptable")).toHaveCount(0);
  expect(await a.evaluate(() => "samePage" in window)).toBe(true);
  // Everything was stored: a real new start knows it all.
  await a.reload();
  for (const text of ["Before", "After 1", "After 2"]) await expect(message(a, text)).toBeVisible({ timeout: 20_000 });
  await expect(a.locator(".undecryptable")).toHaveCount(0);
});
