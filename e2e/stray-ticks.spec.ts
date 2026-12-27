import { expect, test } from "@playwright/test";
import { message, newPage, openMenuOf, PASSWORD, send, signUp, startChat, uniqueName } from "./helpers";

test("messages stay read when the other person's receipt moves to an answer in a thread", async ({ browser }) => {
  const [aName, bName] = [uniqueName("nell"), uniqueName("piet")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await send(b, "Shall we paint?");
  await openMenuOf(b, "Shall we paint?");
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  await send(b, "Blue, I'd say");
  await b.keyboard.press("Escape");
  await expect(b.locator(".info-pane")).toHaveCount(0);
  await send(b, "And bring a ladder");
  const read = message(b, "And bring a ladder").locator(".checks.read");
  await expect(read).toBeVisible({ timeout: 15_000 });

  // The same person answers in the thread with an app that doesn't say so.
  const api = async (method: string, path: string, token: string | null, body?: unknown) =>
    (await fetch(`http://localhost:8008/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
  const { access_token: token } = await api("POST", "/login", null, { type: "m.login.password", identifier: { type: "m.id.user", user: bName }, password: PASSWORD });
  const room = encodeURIComponent((await b.locator(".chat-row").first().getAttribute("data-id"))!);
  const { chunk } = await api("GET", `/rooms/${room}/messages?dir=b&limit=20`, token);
  const inThread = (chunk as { event_id: string; content: { "m.relates_to"?: { rel_type?: string } } }[]).find((e) => e.content["m.relates_to"]?.rel_type === "m.thread")!;
  await api("PUT", `/rooms/${room}/send/m.room.message/${Date.now()}`, token, { msgtype: "m.text", body: "Or green", "m.relates_to": { "m.in_reply_to": { event_id: inThread.event_id } } });
  const moved = a.waitForResponse((r) => /\/receipt\//.test(r.url()) && !!r.request().postData()?.includes('"main"'), { timeout: 20_000 });
  await a.locator(".comments").first().click();
  await expect(a.locator(".info-pane .message", { hasText: "Or green" })).toBeVisible({ timeout: 15_000 });
  await moved;
  await b.waitForTimeout(1500);
  await expect(read).toBeVisible();
});
