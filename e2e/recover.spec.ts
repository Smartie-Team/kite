import { expect, test } from "@playwright/test";
import { message, newPage, send, signUp, startChat, uniqueName } from "./helpers";

/**
 * iOS ends WebKit's network process when it's short of memory, and the databases close with it. An open page can't open
 * them again, so Kite received only messages it couldn't read, lost their keys, and couldn't send, until it was closed and
 * opened by hand. Closing the databases from inside fails in the same way.
 */
test("when the device closes the databases, Kite starts again by itself and loses nothing", async ({ browser }) => {
  test.setTimeout(150_000);
  const [aName, bName] = [uniqueName("ada"), uniqueName("ben")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  a.removeAllListeners("pageerror"); // What was going on in the databases fails.
  await a.addInitScript(() => {
    const all: IDBDatabase[] = [];
    Object.assign(window, { databases: all });
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      const req = open.apply(this, args);
      req.addEventListener("success", () => all.push(req.result));
      return req;
    };
  });
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await send(b, "Before");
  await expect(message(a, "Before")).toBeVisible({ timeout: 15_000 });
  await a.locator(".composer textarea").fill("Half a thought");
  await a.waitForTimeout(1000);

  const again = a.waitForEvent("load", { timeout: 60_000 });
  await a.evaluate(() => (window as unknown as { databases: IDBDatabase[] }).databases.forEach((d) => d.close()));
  await send(b, "While it was broken");
  await again;
  // The chat that was open is open again, with the new message in it, readable, and what was being written.
  await expect(message(a, "While it was broken")).toBeVisible({ timeout: 30_000 });
  await expect(a.locator(".undecryptable")).toHaveCount(0);
  await expect(a.locator(".composer textarea")).toHaveValue("Half a thought");
  await a.getByRole("button", { name: "Send", exact: true }).click();
  await expect(message(b, "Half a thought")).toBeVisible({ timeout: 20_000 });
});
