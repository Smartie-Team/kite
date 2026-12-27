import { expect, type Page } from "@playwright/test";
import { message, PASSWORD, uniqueName } from "./helpers";

/** Sets what a thread notifies about, and asks the server itself what it counts. That decides about pushes as well. */
export async function threadLevels(a: Page, me: string, server: string): Promise<void> {
  const call = async <T = Record<string, string>>(method: string, path: string, token: string | null, body?: unknown) =>
    (await fetch(`http://${server}/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json() as Promise<T>;
  const { access_token: bot } = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { access_token: mine } = await call("POST", "/login", null, { type: "m.login.password", identifier: { type: "m.id.user", user: me }, password: PASSWORD });
  const { room_id } = await call("POST", "/createRoom", bot!, { name: "Workshop", preset: "private_chat", invite: [me] });
  let n = 0;
  const post = async (type: string, content: object) => (await call("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/${type}/${Date.now()}${n++}`, bot!, content)).event_id!;
  const say = (body: string, more: object = {}) => post("m.room.message", { msgtype: "m.text", body, ...more });
  const root = await say("Which glue?");
  const inThread = { "m.relates_to": { rel_type: "m.thread", event_id: root } };
  /** What the server counts as unread in the thread: messages, and mentions among them. */
  let asked = 0;
  const counted = async () => {
    // Synapse gives the same answer for two minutes to the same question.
    const filter = encodeURIComponent(JSON.stringify({ room: { timeline: { limit: ++asked, unread_thread_notifications: true } } }));
    type Sync = { rooms?: { join?: Record<string, { unread_thread_notifications?: Record<string, { notification_count?: number; highlight_count?: number }> }> } };
    const c = (await call<Sync>("GET", `/sync?filter=${filter}`, mine!)).rooms?.join?.[room_id!]?.unread_thread_notifications?.[root];
    return [c?.notification_count ?? 0, c?.highlight_count ?? 0];
  };
  const row = a.locator(".chat-row", { hasText: "Workshop" });
  await row.click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(message(a, "Which glue")).toBeVisible({ timeout: 15_000 });
  await say("The white one", inThread);
  const pane = a.locator(".info-pane");
  const openThread = async () => {
    await a.locator(".comments").click({ timeout: 15_000 });
    await expect(pane.locator(".message").last()).toBeVisible();
  };
  const level = async (label: string) => {
    await pane.getByRole("button", { name: "Thread options" }).click();
    await a.getByRole("menuitem", { name: "Notifications" }).click();
    if (label === "Every reply" && process.env.SHOTS) await a.waitForTimeout(300), await a.screenshot({ path: `${process.env.SHOTS}/thread-level.png` });
    await a.getByRole("menuitem", { name: label }).click();
    await expect(a.locator(".toast").last()).toBeVisible();
    await a.waitForTimeout(800);
    // Read, and closed, so that what comes next is unread.
    await pane.getByRole("button", { name: "Back" }).click();
    await expect.poll(counted, { timeout: 10_000 }).toEqual([0, 0]);
  };
  const fresh = a.locator(".comments .thread-badge");
  await openThread();

  await level("Nothing");
  await say("Quietly", { ...inThread, "m.mentions": { user_ids: [me] } });
  // To the server an encrypted reply is just a reply.
  await post("m.room.encrypted", { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "x", session_id: "x", ...inThread });
  await expect(fresh).toHaveAttribute("data-muted", "true", { timeout: 15_000 });
  expect(await counted()).toEqual([0, 0]);
  await expect(row.locator(".badge")).toHaveCount(0);

  await openThread();
  await level("Only mentions");
  await say("Not for you", inThread);
  await expect(fresh).toContainText("1", { timeout: 15_000 });
  expect(await counted()).toEqual([0, 0]);
  await say("For you", { ...inThread, "m.mentions": { user_ids: [me] } });
  await expect.poll(counted, { timeout: 10_000 }).toEqual([1, 1]);
  await expect(row.locator(".thread-badge")).toHaveText("1", { timeout: 10_000 });

  // The chat is muted, and this thread isn't.
  await row.click({ button: "right" });
  await a.getByRole("menuitem", { name: "Mute", exact: true }).click();
  await openThread();
  await level("Every reply");
  await say("Loudly", inThread);
  await expect.poll(counted, { timeout: 10_000 }).toEqual([1, 0]);
  await expect(row.locator(".thread-badge")).toHaveText("1", { timeout: 15_000 });
  await expect(row.locator(".thread-badge")).not.toHaveAttribute("data-muted", "true");

  // Back to what the chat does, which is nothing.
  await openThread();
  await level("Like the chat");
  await say("As before", inThread);
  await expect(a.locator(".comments")).toContainText("replies");
  await a.waitForTimeout(1500);
  expect(await counted()).toEqual([0, 0]);
}
