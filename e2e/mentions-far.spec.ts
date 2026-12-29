import { expect, test, type Page } from "@playwright/test";
import { message, newPage, PASSWORD, signUp, uniqueName } from "./helpers";

const SERVER = "localhost:8008";
async function group(a: Page, me: string) {
  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const headers = { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const res = await fetch(`http://${SERVER}/_matrix/client/v3${path}`, { method, headers, body: JSON.stringify(body) });
    expect(res.ok, `${method} ${path}`).toBe(true);
    return (await res.json()) as Record<string, string>;
  };
  const bot = (await call("POST", "/register", "", { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } })).access_token!;
  const room = encodeURIComponent((await call("POST", "/createRoom", bot, { name: "Orchard", preset: "public_chat", invite: [me] })).room_id!);
  let n = 0;
  const say = async (body: string, { at = false, root }: { at?: boolean; root?: string } = {}) =>
    (await call("PUT", `/rooms/${room}/send/m.room.message/${n++}`, bot, { msgtype: "m.text", body, "m.mentions": at ? { user_ids: [me] } : {}, ...(root ? { "m.relates_to": { rel_type: "m.thread", event_id: root } } : {}) })).event_id!;
  const root = await say("Apples or pears?");
  const row = a.locator(".chat-row", { hasText: "Orchard" });
  await row.click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(message(a, "Apples or pears?")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(1500);
  const phone = async () => (await call("POST", "/login", "", { type: "m.login.password", identifier: { type: "m.id.user", user: me }, password: PASSWORD })).access_token!;
  const read = async (id: string, thread: string) => call("POST", `/rooms/${room}/receipt/m.read/${encodeURIComponent(id)}`, await phone(), { thread_id: thread });
  return { say, root, row, read };
}

test("the @ button knows of a mention far below the place where reading stopped", async ({ browser }) => {
  const name = uniqueName("ada");
  const a = await newPage(browser);
  await signUp(a, name);
  const { say, row } = await group(a, `@${name}:localhost`);
  await a.goto("about:blank");
  for (let i = 0; i < 170; i++) await say(`Tree ${i}.\nWith a second line.`);
  await say("Can you bring the ladder?", { at: true });
  for (let i = 170; i < 175; i++) await say(`Tree ${i}.\nWith a second line.`);
  await a.goto("/");
  await expect(row.getByRole("img", { name: "You were mentioned" })).toBeVisible({ timeout: 20_000 });
  await expect(message(a, "Tree 1.")).toBeInViewport({ timeout: 20_000 });
  const button = a.getByRole("button", { name: /new mention/ });
  await expect(button).toHaveAccessibleName("Go to 1 new mention", { timeout: 10_000 });
  await button.click();
  await expect(message(a, "bring the ladder")).toBeInViewport({ timeout: 10_000 });
  await expect(button).toHaveCount(0);
});

test("a mention that was read on another device isn't new here any more", async ({ browser }) => {
  const name = uniqueName("ada");
  const a = await newPage(browser);
  await signUp(a, name);
  const { say, root, read } = await group(a, `@${name}:localhost`);
  await say("Pears", { root });
  await a.locator(".message .comments").click({ timeout: 15_000 });
  const pane = a.locator(".info-pane");
  await expect(message(a, "Pears")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(1500);
  await pane.getByRole("button", { name: "Back" }).click();
  for (let i = 0; i < 20; i++) await say(`Pear ${i}.\nWith a second line.`, { root });
  const last = await say("Which kind do you like?", { root, at: true });
  for (let i = 20; i < 30; i++) await say(`Pear ${i}.\nWith a second line.`, { root });
  await a.locator(".message .comments").click();
  const button = pane.getByRole("button", { name: /new mention/ });
  await expect(button).toHaveAccessibleName("Go to 1 new mention", { timeout: 15_000 });
  await a.waitForTimeout(1000);
  await read(last, root);
  await expect(button).toHaveCount(0, { timeout: 10_000 });
  // It goes on after it.
  await expect(message(a, "Pear 20.")).toBeInViewport();
});
