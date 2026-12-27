import { expect, test } from "@playwright/test";
import { message, newPage, PASSWORD, signUp, uniqueName } from "./helpers";

/** The device was away for a while: what's sent gets through, but news from the server doesn't, or the databases are gone. */
test("a thread that was read is read at once, and stays open when Kite has to start again", async ({ browser }) => {
  test.setTimeout(150_000);
  const name = uniqueName("lina");
  const a = await newPage(browser);
  a.removeAllListeners("pageerror"); // What was going on in the databases fails.
  await a.addInitScript(() => {
    const all: IDBDatabase[] = [];
    const test = Object.assign(window, { databases: all, silent: false });
    // The service worker would hide these requests from the test.
    const { fetch } = window;
    window.fetch = async (input, init) => {
      const res = await fetch(input, init);
      return test.silent && /\/sync\?/.test(String(input instanceof Request ? input.url : input)) ? new Promise<never>(() => undefined) : res;
    };
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      const req = open.apply(this, args);
      req.addEventListener("success", () => all.push(req.result));
      return req;
    };
  });
  await signUp(a, name);
  // Not encrypted: there the number comes from the server alone.
  const call = async (method: string, path: string, token: string | null, body: unknown) =>
    (await fetch(`http://localhost:8008/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json() as Promise<Record<string, string>>;
  const { access_token: bot } = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { room_id } = await call("POST", "/createRoom", bot!, { name: "Harbour", preset: "private_chat", invite: [`@${name}:localhost`] });
  let n = 0;
  const say = async (body: string, thread?: string) =>
    (await call("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/m.room.message/${n++}`, bot!, { msgtype: "m.text", body, ...(thread ? { "m.relates_to": { rel_type: "m.thread", event_id: thread } } : {}) })).event_id!;
  await a.locator(".chat-row:visible", { hasText: "Harbour" }).click({ timeout: 15_000 });
  await a.getByRole("button", { name: /^(Accept|Join)/ }).click();
  const root = await say("Who brings the tent?");
  await expect(message(a, "Who brings the tent?")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(1500); // Read.
  await a.goBack();
  for (const text of ["I have one", "It leaks a little"]) await say(text, root);
  const inbox = a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Inbox/ });
  await expect(inbox.locator(".badge")).toHaveText("2", { timeout: 20_000 });
  await inbox.click();
  const row = a.locator(".thread-row:visible");
  await expect(row).toHaveCount(1);

  // From here on the server's answers don't arrive.
  const silent = (on: boolean) => a.evaluate((v) => void Object.assign(window, { silent: v }), on);
  await silent(true);
  const receipt = a.waitForRequest(/\/receipt\//);
  await row.click();
  await expect(message(a, "It leaks a little")).toBeVisible({ timeout: 15_000 });
  await receipt;
  await a.goBack();
  await expect(row).toHaveCount(0);
  await expect(inbox.locator(".badge")).toHaveCount(0);
  await silent(false);

  // The device closes the databases while the app is away. Kite notices on the way back, not with the next message.
  await a.getByRole("tab", { name: "Recent" }).click();
  await row.click();
  await expect(message(a, "It leaks a little")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(1000);
  const again = a.waitForEvent("load", { timeout: 15_000 });
  await a.evaluate(() => {
    (window as unknown as { databases: IDBDatabase[] }).databases.forEach((d) => d.close());
    window.dispatchEvent(new Event("focus"));
  });
  await again;
  await expect(message(a, "It leaks a little")).toBeVisible({ timeout: 30_000 });
  await expect(a.locator(".screen .composer textarea")).toHaveAttribute("placeholder", "Reply");
  await a.locator(".screen").getByRole("button", { name: "Back" }).click();
  await expect(a.getByRole("heading", { name: "Inbox" })).toBeVisible();
});
