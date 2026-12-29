import { expect, type Page } from "@playwright/test";
import { message, PASSWORD, uniqueName } from "./helpers";

/** Lets a test put the app in the background, and freeze it there: then nothing reaches it any more, and requests that were out are dead. */
export async function canLeave(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const app = Object.assign(window, { hiddenNow: false, frozen: false });
    Object.defineProperty(document, "visibilityState", { get: () => (app.hiddenNow ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { get: () => app.hiddenNow });
    const { fetch } = window;
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      const res = await fetch(input, init);
      if (!app.frozen || !/\/sync\?/.test(url)) return res;
      return new Promise((_, no) => init?.signal?.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError"))));
    };
  });
}
export const leave = (page: Page, frozen: boolean) => page.evaluate((frozen) => {
  Object.assign(window, { hiddenNow: true, frozen });
  document.dispatchEvent(new Event("visibilitychange"));
}, frozen);
export const comeBack = (page: Page, tapped?: object) => page.evaluate((data) => {
  const w = Object.assign(window, { hiddenNow: false, frozen: false }) as unknown as { tell(event: string, data: unknown): void };
  document.dispatchEvent(new Event("visibilitychange"));
  if (data) w.tell("pushNotificationActionPerformed", { actionId: "tap", notification: { data } });
}, tapped);

/** Someone else, who writes many replies in a thread while the app is away. On this server the counts come from the server alone. */
export async function threadWhileAway(a: Page, me: string, server: string): Promise<void> {
  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const headers = { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const res = await fetch(`http://${server}/_matrix/client/v3${path}`, { method, headers, body: JSON.stringify(body) });
    expect(res.ok, `${method} ${path}`).toBe(true);
    return (await res.json()) as Record<string, string>;
  };
  const bot = (await call("POST", "/register", "", { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } })).access_token!;
  const other = (await call("POST", "/login", "", { type: "m.login.password", identifier: { type: "m.id.user", user: me }, password: PASSWORD })).access_token!;
  const room = encodeURIComponent((await call("POST", "/createRoom", bot, { name: "Harbour", preset: "private_chat", invite: [me] })).room_id!);
  let n = 0;
  const say = async (body: string, root?: string) =>
    (await call("PUT", `/rooms/${room}/send/m.room.message/${n++}`, bot, { msgtype: "m.text", body, ...(root ? { "m.relates_to": { rel_type: "m.thread", event_id: root } } : {}) })).event_id!;
  const row = a.locator(".chat-row", { hasText: "Harbour" });
  await row.click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(a.locator(".composer")).toBeVisible({ timeout: 15_000 });
  const root = await say("Which boat?");
  await expect(message(a, "Which boat?")).toBeVisible({ timeout: 15_000 });
  await say("Seen before", root);
  await a.locator(".comments").click({ timeout: 15_000 });
  const pane = a.locator(".info-pane");
  await expect(message(a, "Seen before")).toBeInViewport({ timeout: 15_000 });
  await a.waitForTimeout(1500); // Read.
  const atFirst = async (text: string) => {
    await expect(pane.locator(".message", { hasText: text })).toBeInViewport({ timeout: 20_000 });
    await expect(pane.locator(".unread-divider")).toBeInViewport();
    // Right above the first one that's new.
    const [line, first] = await Promise.all([pane.locator(".unread-divider").boundingBox(), pane.locator(".message", { hasText: text }).boundingBox()]);
    expect(first!.y - line!.y).toBeGreaterThan(0);
    expect(first!.y - line!.y).toBeLessThan(70);
  };
  /** Rows of replies tall enough to fill any window a few times over. */
  const talk = async (name: string) => {
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) ids.push(await say(`${name} ${i}.\n${"and on\n".repeat(4)}`, root));
    return ids;
  };

  // Frozen: everything comes at once after the return. What was on screen is read, and the rest still counts.
  await leave(a, true);
  await a.waitForTimeout(300);
  await talk("Early");
  await comeBack(a);
  await atFirst("Early 0.");
  await a.waitForTimeout(2500);
  await atFirst("Early 0.");
  const left = async () => Number(await row.locator(".thread-badge").innerText({ timeout: 10_000 }));
  const some = await left();
  expect(some).toBeGreaterThan(15);
  expect(some).toBeLessThan(30);

  // Read to the end on another device meanwhile, and then there's more.
  await leave(a, true);
  const early = await talk("Middle");
  await call("POST", `/rooms/${room}/receipt/m.read/${encodeURIComponent(early.at(-1)!)}`, other, { thread_id: root });
  const late = await talk("Late");
  await comeBack(a);
  await atFirst("Late 0.");
  // Started again, it goes on after what was on screen before.
  await a.waitForTimeout(2000);
  const rest = await left();
  expect(rest).toBeGreaterThan(15);
  expect(rest).toBeLessThan(30);
  await a.reload();
  await atFirst(`Late ${30 - rest}.`);
  await a.waitForTimeout(2500);
  await atFirst(`Late ${30 - rest}.`);

  // Down to the end, everything is read.
  await pane.getByRole("button", { name: /Go to newest/ }).click();
  await expect(row.locator(".thread-badge")).toHaveCount(0, { timeout: 15_000 });
  await call("POST", `/rooms/${room}/receipt/m.read/${encodeURIComponent(late.at(-1)!)}`, other, { thread_id: root });

  // Kite is closed while someone reads on another device. What it saved is old, and the server's answer takes a while.
  const here = a.url();
  await a.goto("about:blank");
  const next = await talk("Next");
  await call("POST", `/rooms/${room}/receipt/m.read/${encodeURIComponent(next.at(-1)!)}`, other, { thread_id: root });
  await talk("Last");
  let slow = true;
  await a.route(/\/sync\?/, async (route) => {
    if (slow) await new Promise((r) => setTimeout(r, 2500));
    slow = false;
    await route.continue().catch(() => undefined);
  });
  await a.goto(here);
  await atFirst("Last 0.");
  await a.waitForTimeout(2500);
  await atFirst("Last 0.");

  // Read on another device while the thread is open here: first a part of it, then everything. The page stays where it is.
  await a.waitForTimeout(3000);
  const still = () => expect(pane.locator(".message", { hasText: "Last 1." })).toBeInViewport();
  await still();
  const most = await talk("Open");
  await expect(pane.locator(".message", { hasText: "Open 29." })).toHaveCount(1, { timeout: 15_000 });
  const above = (text: string) => expect.poll(() => pane.locator(".unread-divider").evaluate((el) => {
    const all = [...el.closest(".info-pane")!.querySelectorAll(".message")];
    return all.find((m) => el.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING)?.textContent ?? "";
  }), { timeout: 15_000 }).toContain(text);
  await call("POST", `/rooms/${room}/receipt/m.read/${encodeURIComponent(most[19]!)}`, other, { thread_id: root });
  await above("Open 20.");
  await still();
  await expect(row.locator(".thread-badge")).toHaveText("10");
  await call("POST", `/rooms/${room}/receipt/m.read/${encodeURIComponent(most[29]!)}`, other, { thread_id: root });
  await expect(pane.locator(".unread-divider")).toHaveCount(0, { timeout: 15_000 });
  await expect(row.locator(".thread-badge")).toHaveCount(0);
  await still();

  // And while Kite is closed: it opens at the end, with nothing unread.
  await pane.getByRole("button", { name: /Go to newest/ }).click({ timeout: 5000 });
  await a.goto("about:blank");
  const done = await talk("Done");
  await call("POST", `/rooms/${room}/receipt/m.read/${encodeURIComponent(done.at(-1)!)}`, other, { thread_id: root });
  slow = true;
  await a.goto(here);
  await expect(pane.locator(".message", { hasText: "Done 29." })).toBeInViewport({ timeout: 20_000 });
  await a.waitForTimeout(1500);
  await expect(pane.locator(".message", { hasText: "Done 29." })).toBeInViewport();
  await expect(pane.locator(".unread-divider")).toHaveCount(0);
  await expect(row.locator(".thread-badge")).toHaveCount(0);
}
