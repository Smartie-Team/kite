import { expect, type Page } from "@playwright/test";
import { PASSWORD, uniqueName } from "./helpers";

export const call = async (method: string, path: string, token: string | null, body?: unknown) =>
  (await fetch(`http://localhost:8008/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? null : JSON.stringify(body) })).json() as Promise<Record<string, string>>;

/** A chat with someone, in which `lines` have been said, and a way into the account from another device. */
export async function chatWith(page: Page, me: string, name: string, lines: string[]) {
  const { access_token: bot } = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { room_id } = await call("POST", "/createRoom", bot!, { name, preset: "private_chat", invite: [`@${me}:localhost`] });
  const room = encodeURIComponent(room_id!);
  const say = async (body: string, more: object = {}) => (await call("PUT", `/rooms/${room}/send/m.room.message/${Math.random()}`, bot!, { msgtype: "m.text", body, ...more })).event_id!;
  await page.locator(".chat-row", { hasText: name }).click({ timeout: 20_000 });
  await page.getByRole("button", { name: /^Join/ }).click();
  await expect(page.locator(".composer:visible")).toBeVisible({ timeout: 15_000 });
  const ids: string[] = [];
  for (const line of lines) ids.push(await say(line));
  const { access_token: mine } = await call("POST", "/login", null, { type: "m.login.password", identifier: { type: "m.id.user", user: me }, password: PASSWORD });
  const data = `/user/${encodeURIComponent(`@${me}:localhost`)}/account_data/app.kite.reminders`;
  const remove = (id: string) => call("PUT", `/rooms/${room}/redact/${encodeURIComponent(id)}/${Math.random()}`, bot!, {});
  return { roomId: room_id!, say, remove, ids, reminders: () => call("GET", data, mine!) as Promise<{ items?: Record<string, { room: string; at: number }> }>, setReminders: (items: object) => call("PUT", data, mine!, { items }) };
}
