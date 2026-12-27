import { expect, type Page } from "@playwright/test";
import { message, PASSWORD, send, uniqueName } from "./helpers";

/** Where the app stops while a message is on its way. */
export type Cut = "before the server has it" | "before the answer" | "before the news";

/**
 * iOS stops an app at any moment and later throws it away. A message that was on its way then must arrive once, and
 * mustn't hold up what comes after it.
 */
export async function cutOff(a: Page, me: string, server: string, cut: Cut, inThread: boolean): Promise<void> {
  const call = async (method: string, path: string, token: string | null, body?: unknown) =>
    (await fetch(`http://${server}/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json() as Promise<Record<string, any>>;
  const { access_token: bot } = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { room_id } = await call("POST", "/createRoom", bot!, { name: "Cut off", preset: "private_chat", invite: [me] });
  const room = `/rooms/${encodeURIComponent(room_id!)}`;
  let n = 0;
  const say = async (body: string, relates?: object) => (await call("PUT", `${room}/send/m.room.message/${n++}`, bot!, { msgtype: "m.text", body, ...(relates ? { "m.relates_to": relates } : {}) })).event_id as string;
  const onServer = async (body: string) => ((await call("GET", `${room}/messages?dir=b&limit=100`, bot!)).chunk as { content: { body?: string } }[]).filter((e) => e.content.body === body).length;
  const root = await say("What about lunch?");
  await say("Soup", { rel_type: "m.thread", event_id: root });
  const row = a.locator(".chat-row", { hasText: "Cut off" });
  await row.click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(a.locator(".comments")).toBeVisible({ timeout: 15_000 });
  const place = a.locator(inThread ? ".info-pane" : ".chat");
  const enter = async () => {
    if (inThread && !(await place.locator(".composer").isVisible())) await a.locator(".comments").click();
    await expect(place.locator(".composer").last()).toBeVisible({ timeout: 15_000 });
  };
  await enter();
  await a.waitForTimeout(2500); // The first save of the chats.

  // From here on the app hears nothing more. Inside the page, because WebKit loses the long request otherwise.
  await a.evaluate((cut) => {
    const real = window.fetch;
    const never = new Promise<Response>(() => undefined);
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (/\/sync\?/.test(url)) return never;
      if (!/\/send\//.test(url) || cut === "before the news") return real(input, init);
      if (cut === "before the answer") await real(input, init);
      return never;
    };
  }, cut);
  await a.waitForTimeout(300);
  // The request for news that's already waiting still gets an answer. This one uses it up.
  await say("Nobody hears this");
  await a.waitForTimeout(800);
  await send(a, "On its way");
  if (cut === "before the server has it") await a.waitForTimeout(1000);
  else await expect.poll(() => onServer("On its way"), { timeout: 10_000 }).toBe(1);
  await a.waitForTimeout(500);
  // Meanwhile enough happens that the server leaves a gap.
  for (let i = 0; i < 40; i++) await say(`Meanwhile ${i}`);
  await a.reload();
  await expect(a.locator(".tab-bar").or(a.locator(".composer")).first()).toBeVisible({ timeout: 20_000 });
  await a.waitForTimeout(3000);
  if (!(await a.locator(".chat .composer").first().isVisible())) await row.click();
  await expect.poll(() => onServer("On its way"), { timeout: 20_000 }).toBe(1);

  // The first message and the first reaction after that go out at once.
  if (inThread && !(await a.locator(".info-pane .composer").isVisible())) {
    const reply = await say("Still there?", { rel_type: "m.thread", event_id: root });
    expect(reply).toBeTruthy();
    await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Inbox/ }).click();
    await a.locator(".thread-row", { hasText: "What about lunch" }).click({ timeout: 15_000 });
  }
  await expect(place.locator(".composer").last()).toBeVisible({ timeout: 15_000 });
  await send(a, "The first one after");
  await expect(message(a, "The first one after").locator(".checks:not(.sending)")).toBeVisible({ timeout: 10_000 });
  await expect(a.getByText("Not sent")).toHaveCount(0);
  await expect.poll(() => onServer("The first one after")).toBe(1);
  await say("React to me", inThread ? { rel_type: "m.thread", event_id: root } : undefined);
  const target = place.locator(".message", { hasText: "React to me" }).last();
  await expect(target).toBeVisible({ timeout: 15_000 });
  await target.hover();
  await target.locator(".hover-react").click();
  await expect(target.locator(".reaction")).toHaveCount(1);
  await a.waitForTimeout(1500);
  await expect(target.locator(".reaction")).toHaveCount(1);
  await expect(a.getByText(/blocked by other events/)).toHaveCount(0);
  await expect(a.locator(".tick.failed")).toHaveCount(0);
  expect(await a.locator(".timeline .message", { hasText: "On its way" }).count()).toBeLessThanOrEqual(1);

  // And it stays that way.
  await a.reload();
  await a.waitForTimeout(4000);
  await expect(a.locator(".tick.failed")).toHaveCount(0);
  await expect(a.getByText("Not sent")).toHaveCount(0);
  expect(await onServer("On its way")).toBe(1);
}
