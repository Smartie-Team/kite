import { expect, test, type Page } from "@playwright/test";
import { message, newPage, PASSWORD, signUp, uniqueName } from "./helpers";
import { canLeave, comeBack, leave } from "./cameBack";
import { asIphone } from "./ios";

const API = "http://localhost:8008/_matrix/client/v3";
async function call(method: string, path: string, token: string | null, body?: object): Promise<Record<string, string>> {
  const res = await fetch(API + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
  expect(res.ok, `${method} ${path}`).toBe(true);
  return (await res.json()) as Record<string, string>;
}
/** A chat with two threads and a message so old that this device doesn't have it. */
async function harbour(a: Page, name: string) {
  const { access_token: bot } = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { room_id } = await call("POST", "/createRoom", bot!, { name: "Harbour", preset: "private_chat", invite: [`@${name}:localhost`] });
  let n = 0;
  const put = async (type: string, content: object) => (await call("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/${type}/${n++}`, bot!, content)).event_id!;
  const say = (body: string, thread?: string) => put("m.room.message", { msgtype: "m.text", body, ...(thread ? { "m.relates_to": { rel_type: "m.thread", event_id: thread } } : {}) });
  const like = (id: string) => put("m.reaction", { "m.relates_to": { rel_type: "m.annotation", event_id: id, key: "👍" } });
  const old = await say("Long ago");
  for (let i = 0; i < 160; i++) await say(`Filler ${i}`);
  const [boats, ropes] = [await say("Which boat?"), await say("Which rope?")];
  await a.locator(".chat-row:visible", { hasText: "Harbour" }).click();
  await a.getByRole("button", { name: /^(Accept|Join)/ }).click();
  await expect(message(a, "Which rope?")).toBeVisible({ timeout: 15_000 });
  await say("The blue one", boats);
  await say("The long one", ropes);
  const row = (text: string) => a.locator(".thread-row:visible", { hasText: text });
  await a.goBack();
  await a.getByRole("button", { name: /Inbox/ }).click();
  for (const [text, reply] of [["Which boat?", "The blue one"], ["Which rope?", "The long one"]] as const) {
    await row(text).click({ timeout: 15_000 });
    await expect(message(a, reply)).toBeInViewport({ timeout: 15_000 });
    await a.waitForTimeout(1500);
    await a.goBack();
  }
  await a.getByRole("tab", { name: "Recent" }).click();
  await expect(row("Which boat?").locator(".badge")).toHaveCount(0);
  return { say, like, old, boats, ropes, row };
}

test("a reaction to a message that isn't here doesn't hold up the news", async ({ browser }) => {
  const name = uniqueName("nina");
  const a = await newPage(browser, { serviceWorkers: "block" });
  await asIphone(a);
  await signUp(a, name);
  const { say, like, old, boats, row } = await harbour(a, name);
  // The old message never comes.
  await a.route(/\/rooms\/[^/]+\/event\//, () => undefined);
  await like(old);
  await a.waitForTimeout(500);
  await say("Or the green one", boats);
  await expect(row("Which boat?").locator(".badge")).toHaveText("1", { timeout: 8000 });
  await row("Which boat?").click();
  await expect(message(a, "Or the green one")).toBeInViewport();
});

test("what was read before the server has answered is read, also after leaving at once", async ({ browser }) => {
  const name = uniqueName("nina");
  const a = await newPage(browser, { serviceWorkers: "block" });
  await asIphone(a);
  await canLeave(a);
  await signUp(a, name);
  const { say, boats, ropes, row } = await harbour(a, name);
  const last = await say("Or the green one", boats);
  await expect(row("Which boat?").locator(".badge")).toHaveText("1", { timeout: 8000 });
  await leave(a, true);
  await a.waitForTimeout(500);
  await say("Or the short one", ropes);
  // Back, but the server takes its time.
  let slow = true;
  await a.route(/\/sync\?/, async (route) => {
    while (slow) await new Promise((r) => setTimeout(r, 200));
    await route.continue().catch(() => undefined);
  });
  const read: string[] = [];
  a.on("request", (r) => {
    const id = /\/receipt\/[^/]+\/([^/?]+)/.exec(r.url())?.[1];
    if (id) read.push(decodeURIComponent(id));
  });
  await comeBack(a);
  await row("Which boat?").click();
  await expect(message(a, "Or the green one")).toBeInViewport();
  await a.waitForTimeout(1200);
  await a.goBack();
  await expect(row("Which boat?").locator(".badge")).toHaveCount(0, { timeout: 2000 });
  // A receipt now could make the server forget what this device doesn't know about yet.
  expect(read).toEqual([]);
  slow = false;
  await expect.poll(() => read, { timeout: 15_000 }).toEqual([last]);
  await expect(row("Which boat?").locator(".badge")).toHaveCount(0);
  await expect(row("Which rope?").locator(".badge")).toHaveText("1");
});

test("news go on when the connection dies while Kite is open", async ({ browser }) => {
  const name = uniqueName("nina");
  const a = await newPage(browser, { serviceWorkers: "block" });
  await asIphone(a);
  // From the network to nowhere: whatever waits for news stays without an answer, and new requests get through.
  await a.addInitScript(() => {
    const { fetch } = window;
    const w = Object.assign(window, { dead: 0, waiting: 0 });
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/\/sync\?.*timeout=[1-9]/.test(url)) return fetch(input, init);
      w.waiting++;
      const mine = w.waiting;
      const res = await fetch(input, init);
      return mine <= w.dead ? new Promise((_, no) => init?.signal?.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError")))) : res;
    };
  });
  await signUp(a, name);
  const { say, boats, row } = await harbour(a, name);
  await row("Which boat?").click();
  await expect(message(a, "The blue one")).toBeInViewport({ timeout: 15_000 });
  await a.waitForTimeout(1500);
  await a.evaluate(() => { const w = window as unknown as { dead: number; waiting: number }; w.dead = w.waiting; });
  await a.locator(".composer textarea").last().fill("Which one then?");
  await a.getByRole("button", { name: "Send", exact: true }).last().click();
  await say("The green one", boats);
  await expect(message(a, "The green one")).toBeInViewport({ timeout: 8000 });
});
