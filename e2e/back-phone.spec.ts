import { expect, test } from "@playwright/test";
import { message, newPage, openMenuOf, PASSWORD, signUp, startChat, uniqueName } from "./helpers";
import { canLeave, comeBack, leave } from "./cameBack";
import { asIphone } from "./ios";

const API = "http://localhost:8008/_matrix/client/v3";
async function call(method: string, path: string, token: string | null, body?: object): Promise<Record<string, string>> {
  const res = await fetch(API + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
  expect(res.ok, `${method} ${path}`).toBe(true);
  return (await res.json()) as Record<string, string>;
}

const MANY = 25;
type How = "messages came in the background" | "the app was frozen" | "the app was thrown away" | "a push led back" | "a push started the app";
const WAYS: How[] = ["messages came in the background", "the app was frozen", "the app was thrown away", "a push led back", "a push started the app"];

for (const where of ["thread", "chat"]) for (const how of WAYS) test(`in a ${where}, what came while nobody looked stays unread: ${how}`, async ({ browser }) => {
  const name = uniqueName("nina");
  const a = await newPage(browser, { serviceWorkers: "block" });
  await asIphone(a);
  await canLeave(a);
  await signUp(a, name);
  const { access_token: bot } = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { room_id } = await call("POST", "/createRoom", bot!, { name: "Harbour", preset: "private_chat", invite: [`@${name}:localhost`] });
  let n = 0;
  const say = async (body: string, thread?: string) =>
    (await call("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/m.room.message/${n++}`, bot!, { msgtype: "m.text", body, ...(thread ? { "m.relates_to": { rel_type: "m.thread", event_id: thread } } : {}) })).event_id!;
  await a.locator(".chat-row:visible", { hasText: "Harbour" }).click();
  await a.getByRole("button", { name: /^(Accept|Join)/ }).click();
  await expect(a.locator(".composer textarea").last()).toBeVisible({ timeout: 15_000 });
  const root = await say("Which boat?");
  await expect(message(a, "Which boat?")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(800); // The chat itself is read.
  const thread = where === "thread" ? root : undefined;
  await say("Seen before", thread);
  if (thread) await a.locator(".comments:visible").click({ timeout: 15_000 });
  await expect(message(a, "Seen before")).toBeInViewport({ timeout: 15_000 });
  await a.waitForTimeout(1500); // Read.
  const pushed = how.startsWith("a push");
  if (pushed) {
    await a.goBack();
    if (thread) await a.goBack();
    await expect(a.locator(".tab-bar")).toBeVisible();
  }

  const read: string[] = [];
  a.on("request", (r) => {
    const id = /\/receipt\/[^/]+\/([^/?]+)/.exec(r.url())?.[1];
    if (id) read.push(decodeURIComponent(id));
  });
  const closed = how === "the app was thrown away" || how === "a push started the app";
  await leave(a, how !== "messages came in the background");
  await a.waitForTimeout(500);
  if (closed) await a.goto("about:blank");
  const ids: string[] = [];
  for (let i = 0; i < MANY; i++) ids.push(await say(`News ${i}.`, thread));
  if (!closed) await a.waitForTimeout(1500);
  const tapped = { room_id, event_id: ids.at(-1) };
  if (how === "a push started the app") await a.addInitScript((data) => {
    const w = window as unknown as { Capacitor: { nativeCallback: (p: string, m: string, o: { eventName: string }, cb: (d: unknown) => void) => Promise<string> } };
    const listen = w.Capacitor.nativeCallback;
    w.Capacitor.nativeCallback = async (p, m, o, cb) => {
      if (o.eventName === "pushNotificationActionPerformed") setTimeout(() => cb({ actionId: "tap", notification: { data } }));
      return listen(p, m, o, cb);
    };
  }, tapped);
  if (closed) await a.goto("/");
  else await comeBack(a, pushed ? tapped : undefined);

  await expect(message(a, "News 0.")).toBeInViewport({ timeout: 20_000 });
  await a.waitForTimeout(3000);
  await expect(message(a, "News 0.")).toBeInViewport();
  await expect(a.locator(".unread-divider:visible")).toBeInViewport();
  await expect(message(a, `News ${MANY - 1}.`)).not.toBeInViewport();
  expect(read.map((id) => ids.indexOf(id)).filter((i) => i > 20)).toEqual([]);

  // Nothing is lost on the way out: what wasn't on screen still counts.
  const seen = Math.max(-1, ...read.map((id) => ids.indexOf(id)));
  for (let i = thread && !pushed ? 2 : 1; i > 0; i--) {
    await a.getByRole("button", { name: "Back" }).last().click();
    await a.waitForTimeout(600);
  }
  const row = a.locator(".chat-row:visible, .inbox-head:visible", { hasText: "Harbour" }).first();
  await expect(row.locator(".badge").first()).toHaveText(String(MANY - 1 - seen), { timeout: 10_000 });
});

test("in an encrypted chat, a thread opens at the first new reply after the app was away", async ({ browser }) => {
  test.setTimeout(150_000);
  const [aName, bName] = [uniqueName("nina"), uniqueName("omar")];
  const a = await newPage(browser, { serviceWorkers: "block" });
  await canLeave(a);
  const b = await newPage(browser);
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(b, a, aName);
  const write = async (text: string) => {
    await b.locator(".composer textarea").last().fill(text);
    await b.getByRole("button", { name: "Send", exact: true }).last().click();
    await expect(message(b, text)).toBeVisible();
  };
  await write("Which boat?");
  await expect(message(a, "Which boat?")).toBeVisible({ timeout: 15_000 });
  await openMenuOf(b, "Which boat?");
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  await write("Seen before");
  await a.locator(".comments:visible").click({ timeout: 15_000 });
  await expect(message(a, "Seen before")).toBeInViewport({ timeout: 15_000 });
  await a.waitForTimeout(1500);
  const atFirst = async (text: string) => {
    await expect(message(a, text)).toBeInViewport({ timeout: 20_000 });
    await a.waitForTimeout(2500);
    await expect(message(a, text)).toBeInViewport();
    await expect(a.locator(".unread-divider:visible").last()).toBeInViewport();
  };
  await leave(a, true);
  for (let i = 0; i < 22; i++) await write(`News ${i}.`);
  await comeBack(a);
  await atFirst("News 0.");
  await expect(message(a, "News 21.")).not.toBeInViewport();
  await a.getByRole("button", { name: /Go to newest/ }).last().click();
  await expect(message(a, "News 21.")).toBeInViewport();
  await a.waitForTimeout(1500);

  await leave(a, false);
  await a.goto("about:blank");
  for (let i = 0; i < 22; i++) await write(`Later ${i}.`);
  await a.goto("/");
  await atFirst("Later 0.");
  await expect(message(a, "Later 21.")).not.toBeInViewport();
});
