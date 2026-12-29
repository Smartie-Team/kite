import { expect, test, type Page } from "@playwright/test";
import { canLeave, comeBack, leave } from "./cameBack";
import { message, newPage, signUp, startChat, uniqueName } from "./helpers";

/** Lets a test do what iOS does when it takes the databases away: whoever stores message keys from then on never hears that it's done. */
const canGetStuck = (page: Page) => page.addInitScript(() => {
  const app = Object.assign(window, { stuck: false, waiting: 0 });
  const { transaction } = IDBDatabase.prototype;
  IDBDatabase.prototype.transaction = function (...args) {
    const txn = transaction.apply(this, args);
    if (!app.stuck || args[1] !== "readwrite" || !/crypto/.test(this.name)) return txn;
    app.waiting++;
    for (const on of ["oncomplete", "onerror", "onabort"]) Object.defineProperty(txn, on, { set: () => undefined, get: () => null });
    txn.addEventListener = () => undefined;
    return txn;
  };
});
const getStuck = (page: Page) => page.evaluate(() => void Object.assign(window, { stuck: true }));
async function send(page: Page, text: string) {
  await page.locator(".composer textarea").last().fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).last().click();
}
const waiting = (page: Page) => page.evaluate(() => (window as unknown as { waiting: number }).waiting);

test("Kite says that it's behind when an answer never gets done, and gets the messages by itself", async ({ browser }) => {
  test.setTimeout(150_000);
  const [a, b] = await Promise.all([newPage(browser), newPage(browser)]);
  await Promise.all([canGetStuck(a), canLeave(a)]);
  const [rose, tom] = [uniqueName("rose"), uniqueName("tom")];
  await Promise.all([signUp(a, rose), signUp(b, tom)]);
  await startChat(b, a, rose);
  await send(b, "Before");
  await expect(message(a, "Before")).toBeVisible({ timeout: 20_000 });

  await getStuck(a);
  await send(b, "While it hangs");
  await expect.poll(() => waiting(a), { timeout: 20_000 }).toBeGreaterThan(0);
  await leave(a, false);
  await comeBack(a);
  // It used to look as if all was well here, for as long as someone cared to wait.
  await expect(a.locator(".chat-header")).toContainText("updating…", { timeout: 8000 });
  await expect(message(a, "While it hangs")).toBeVisible({ timeout: 40_000 });
  await expect(a.locator(".chat-header")).not.toContainText("updating…", { timeout: 15_000 });
  await send(b, "And after");
  await expect(message(a, "And after")).toBeVisible({ timeout: 15_000 });
});
