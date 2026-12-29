import { expect, type Page } from "@playwright/test";
import { PASSWORD, uniqueName } from "./helpers";

type Json = Record<string, any>;
/** Someone who writes through the server alone, and a group with them. `me` is invited. */
export async function groupWithBot(me: string, name: string, server = "localhost:8008") {
  const call = async (method: string, path: string, token: string | null, body?: object): Promise<Json> => {
    const res = await fetch(`http://${server}/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
    expect(res.ok, `${method} ${path}: ${res.status}`).toBe(true);
    return (await res.json()) as Json;
  };
  const reg = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const token = reg.access_token as string;
  const id = (await call("POST", "/createRoom", token, { name, preset: "private_chat", invite: [me] })).room_id as string;
  const room = encodeURIComponent(id);
  let n = 0;
  const post = async (content: object) => (await call("PUT", `/rooms/${room}/send/m.room.message/${n++}`, token, content)).event_id as string;
  return {
    id, post, user: reg.user_id as string,
    say: (body: string, thread?: string) => post({ msgtype: "m.text", body, ...(thread ? { "m.relates_to": { rel_type: "m.thread", event_id: thread } } : {}) }),
    /** The newest messages first, as the server has them. */
    messages: async () => ((await call("GET", `/rooms/${room}/messages?dir=b&limit=50`, token)).chunk as Json[]).filter((e) => e.type === "m.room.message"),
    /** Uploads something, and says where it lies. */
    upload: async (data: Buffer, type: string) => {
      const res = await fetch(`http://${server}/_matrix/media/v3/upload`, { method: "POST", headers: { "Content-Type": type, Authorization: `Bearer ${token}` }, body: new Uint8Array(data) });
      return ((await res.json()) as { content_uri: string }).content_uri;
    },
  };
}
export async function join(a: Page, name: string): Promise<void> {
  await a.locator(".chat-row:visible", { hasText: name }).click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^(Accept|Join)/ }).click();
  await expect(a.locator(".composer textarea").last()).toBeVisible({ timeout: 15_000 });
}
