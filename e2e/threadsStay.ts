import { expect, type Page } from "@playwright/test";
import { message, openMenuOf, PASSWORD, send, uniqueName } from "./helpers";

const section = (a: Page, name: RegExp) => a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name });

/** Tuwunel stops counting the unread replies in all threads of a chat when someone writes in it. They stay unread here. */
export async function threadsStay(a: Page, me: string, server: string): Promise<void> {
  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const headers = { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const res = await fetch(`http://${server}/_matrix/client/v3${path}`, { method, headers, body: JSON.stringify(body) });
    expect(res.ok, `${method} ${path}`).toBe(true);
    return (await res.json()) as Record<string, string>;
  };
  const bot = (await call("POST", "/register", "", { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } })).access_token!;
  const phone = (await call("POST", "/login", "", { type: "m.login.password", identifier: { type: "m.id.user", user: me }, password: PASSWORD })).access_token!;
  const room = encodeURIComponent((await call("POST", "/createRoom", bot, { name: "Workshop", preset: "private_chat", invite: [me] })).room_id!);
  let n = 0;
  const say = async (body: string, root?: string, who = bot) =>
    (await call("PUT", `/rooms/${room}/send/m.room.message/${Date.now()}${n++}`, who, { msgtype: "m.text", body, ...(root ? { "m.relates_to": { rel_type: "m.thread", event_id: root } } : {}) })).event_id!;
  const [glue, paint, nails] = [await say("Which glue?"), await say("Which paint?"), await say("Which nails?")];
  const row = a.locator(".chat-row", { hasText: "Workshop" });
  await row.click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(message(a, "Which nails")).toBeVisible({ timeout: 15_000 });
  await say("The white one", glue);
  await say("The yellow one", glue);
  const blue = await say("Blue", paint);
  await say("Short ones", nails);
  const bar = (text: string) => a.locator(".message", { hasText: text }).locator(".thread-badge");
  await expect(bar("Which glue")).toHaveText("2", { timeout: 15_000 });
  await expect(bar("Which paint")).toHaveText("1");
  await expect(bar("Which nails")).toHaveText("1");

  await send(a, "Back in a minute");
  await expect(message(a, "Back in a minute").getByRole("img", { name: "Sent" })).toBeVisible();
  await a.waitForTimeout(2000);
  await expect(bar("Which glue")).toHaveText("2");
  await expect(bar("Which paint")).toHaveText("1");
  await expect(row.locator(".thread-badge")).toHaveText("4");

  // What comes later is added, also after another message from the phone.
  await say("Or the clear one", glue);
  await expect(bar("Which glue")).toHaveText("3", { timeout: 15_000 });
  await say("From my phone", undefined, phone);
  await expect(message(a, "From my phone")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(1500);
  await expect(bar("Which glue")).toHaveText("3");

  await a.reload();
  await expect(row.locator(".thread-badge")).toHaveText("5", { timeout: 20_000 });
  await row.click();
  await expect(bar("Which glue")).toHaveText("3", { timeout: 15_000 });

  // Read on the phone, answered on the phone, and read here.
  await call("POST", `/rooms/${room}/receipt/m.read/${encodeURIComponent(blue)}`, phone, { thread_id: paint });
  await expect(bar("Which paint")).toHaveCount(0, { timeout: 15_000 });
  await say("Got them", nails, phone);
  await expect(bar("Which nails")).toHaveCount(0, { timeout: 15_000 });
  await expect(bar("Which glue")).toHaveText("3");
  await a.locator(".message", { hasText: "Which glue" }).locator(".comments").click();
  await expect(a.locator(".info-pane .message", { hasText: "Or the clear one" })).toBeVisible();
  await expect(row.locator(".thread-badge")).toHaveCount(0, { timeout: 15_000 });
  await a.keyboard.press("Escape");
  await expect(a.locator(".info-pane")).toHaveCount(0);

  // The whole chat marked as read takes them along, here and from the phone.
  for (const where of ["here", "phone"]) {
    const last = await say(`And one more for ${where}`, glue);
    await expect(bar("Which glue")).toHaveText("1", { timeout: 15_000 });
    await send(a, `Wait, ${where}`);
    await a.waitForTimeout(1500);
    await expect(bar("Which glue")).toHaveText("1");
    if (where === "here") {
      await section(a, /Inbox/).click();
      await a.locator(".inbox-head", { hasText: "Workshop" }).getByTitle("Mark as read").click();
      await expect(a.locator(".thread-row")).toHaveCount(0, { timeout: 15_000 });
      await section(a, /Chats/).click();
    } else await call("POST", `/rooms/${room}/receipt/m.read/${encodeURIComponent(last)}`, phone, {});
    await expect(row.locator(".thread-badge")).toHaveCount(0, { timeout: 15_000 });
    await expect(bar("Which glue")).toHaveCount(0);
  }
  await a.reload();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await a.waitForTimeout(1500);
  await expect(row.locator(".thread-badge")).toHaveCount(0);
}

/** The same in an encrypted chat, where the SDK does part of the counting. */
export async function threadsStayEncrypted(a: Page, b: Page, me: string): Promise<void> {
  await b.getByRole("button", { name: /New message/ }).first().click();
  await b.locator(".row", { hasText: "New group" }).click();
  await b.locator(".people-picker input").fill(me);
  await b.locator(".people-picker .row", { hasText: me }).first().click();
  await b.getByRole("button", { name: "Next" }).click();
  await b.getByLabel("Group name").fill("Boathouse");
  await b.getByRole("button", { name: "Create", exact: true }).click();
  await expect(b.locator(".chat-header")).toContainText("Boathouse", { timeout: 15_000 });
  const row = a.locator(".chat-row", { hasText: "Boathouse" });
  await row.click({ timeout: 15_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(a.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await send(b, "The oars are gone");
  await expect(message(a, "The oars are gone")).toBeVisible({ timeout: 15_000 });
  await openMenuOf(b, "The oars are gone");
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  const bar = a.locator(".comments .thread-badge");
  const reply = async (text: string, count: string) => {
    await send(b, text);
    await expect(bar).toHaveText(count, { timeout: 15_000 });
  };
  await reply("Look in the shed", "1");
  await reply("Or under the boat", "2");
  await send(a, "I am on my way");
  // The other person has the chat open, so it may be read right away.
  await expect(message(a, "I am on my way").getByRole("img", { name: /^(Sent|Read)$/ })).toBeVisible();
  await a.waitForTimeout(2000);
  await expect(bar).toHaveText("2");
  await reply("Or at the pier", "3");
  await a.reload();
  await expect(row.locator(".thread-badge")).toHaveText("3", { timeout: 20_000 });
  await section(a, /Inbox/).click();
  await a.locator(".thread-row", { hasText: "The oars are gone" }).click();
  await expect(a.locator(".info-pane .message", { hasText: "Or at the pier" })).toBeVisible({ timeout: 15_000 });
  await section(a, /Chats/).click();
  await expect(row.locator(".thread-badge")).toHaveCount(0, { timeout: 15_000 });
}
