import { expect, test, type Page } from "@playwright/test";
import { message, newPage, signUp, uniqueName } from "./helpers";
import { asIphone } from "./ios";

const API = "http://localhost:8008/_matrix/client/v3";
async function call(method: string, path: string, token: string | null, body?: object): Promise<Record<string, string>> {
  const res = await fetch(API + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
  return (await res.json()) as Record<string, string>;
}
/** iOS keeps a tap until the page listens for it. */
const tap = (a: Page, data: object) =>
  a.evaluate(async (data) => {
    const { tell } = window as unknown as { tell(event: string, data: unknown): void };
    tell("pushNotificationActionPerformed", { actionId: "tap", notification: { data } });
  }, data);

test("a notification opens the thread its message is in, and otherwise the chat", async ({ browser }) => {
  const name = uniqueName("nina");
  const a = await newPage(browser);
  await asIphone(a);
  await signUp(a, name);
  const user = uniqueName("bot");
  const { access_token: bot } = await call("POST", "/register", null, { username: user, password: "correct horse battery", auth: { type: "m.login.dummy" } });
  const { room_id } = await call("POST", "/createRoom", bot!, { name: "Harbour", preset: "private_chat", invite: [`@${name}:localhost`] });
  let n = 0;
  const say = async (body: string, thread?: string) =>
    (await call("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/m.room.message/${n++}`, bot!, { msgtype: "m.text", body, ...(thread ? { "m.relates_to": { rel_type: "m.thread", event_id: thread } } : {}) })).event_id!;
  await a.locator(".chat-row:visible", { hasText: "Harbour" }).click();
  await a.getByRole("button", { name: /^(Accept|Join)/ }).click();
  await expect(a.locator(".composer textarea").last()).toBeVisible({ timeout: 15_000 });
  await a.goBack();

  const root = await say("Which boat?");
  const reply = await say("The blue one", root);
  const plain = await say("It leaves at nine");
  await expect(a.locator(".chat-row:visible", { hasText: "It leaves at nine" })).toBeVisible({ timeout: 15_000 });
  const thread = a.locator(".chat", { hasText: "The blue one" }).last();

  // The message has arrived already.
  await tap(a, { room_id, event_id: reply });
  await expect(thread.locator(".composer textarea")).toHaveAttribute("placeholder", "Reply");
  await a.goBack();
  // Back in the list, where the chat itself is still unread.
  await expect(a.locator(".chat-row:visible", { hasText: "Harbour" }).locator(".badge:not(.thread-badge)")).toBeVisible();
  await tap(a, { room_id, event_id: plain });
  await expect(message(a, "It leaves at nine")).toBeVisible();
  await expect(a.locator(".composer textarea").last()).toHaveAttribute("placeholder", "Message");
  await a.goBack();

  // The tap starts the app, which was in another place before.
  await a.addInitScript(({ room_id, reply }) => {
    const w = window as unknown as { Capacitor: { nativeCallback: (p: string, m: string, o: { eventName: string }, cb: (d: unknown) => void) => Promise<string> } };
    const listen = w.Capacitor.nativeCallback;
    w.Capacitor.nativeCallback = async (p, m, o, cb) => {
      if (o.eventName === "pushNotificationActionPerformed") setTimeout(() => cb({ actionId: "tap", notification: { data: { room_id, event_id: reply } } }));
      return listen(p, m, o, cb);
    };
  }, { room_id, reply });
  await a.locator(".chat-row:visible", { hasText: "Harbour" }).click();
  await expect(message(a, "It leaves at nine")).toBeVisible();
  await a.reload();
  await expect(message(a, "The blue one")).toBeVisible({ timeout: 20_000 });
  await expect(a.locator(".composer textarea").last()).toHaveAttribute("placeholder", "Reply");
});
