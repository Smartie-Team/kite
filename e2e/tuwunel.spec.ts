import { expect, test, type Page } from "@playwright/test";
import { message, newPage, PASSWORD, send, uniqueName, openMenuOf } from "./helpers";
import { fakeCamera, openLinkDevice, openQrOnNewDevice, pointCamera } from "./qr";
import { canLeave, threadWhileAway } from "./cameBack";
import { cutOff, type Cut } from "./cutOff";
import { hearsSomeone } from "./heard";
import { longAgo } from "./longAgo";
import { SCENES, setScene } from "./scenes";
import { startRandomSession } from "./session";
import { strayAnswers } from "./strays";
import { threadLevels } from "./threadLevels";
import { chatLevels } from "./chatLevels";
import { threadMentions } from "./threadMentions";
import { threadsStay, threadsStayEncrypted } from "./threadsStay";
import { World } from "./world";

/** Needs the Tuwunel homeserver: `pnpm homeserver:tuwunel`. It signs people in and hands out call tokens in its own way. */
const SERVER = "localhost:8010";
test.beforeAll(async () => {
  const up = await fetch(`http://${SERVER}/_matrix/client/versions`).then((r) => r.ok, () => false);
  test.skip(!up, "Start Tuwunel with pnpm homeserver:tuwunel");
});

async function createUser(username: string) {
  const res = await fetch(`http://${SERVER}/_matrix/client/v3/register`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password: PASSWORD, inhibit_login: true, auth: { type: "m.login.dummy" } }),
  });
  expect(res.status, await res.text()).toBe(200);
}

/** Lets the server accept a page without https. */
async function asApp(page: Page) {
  // Tuwunel wants https from websites, which the test page doesn't have. It registers as an app on this computer instead.
  await page.route(/\/oidc\/registration$/, (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    return route.continue({ postData: JSON.stringify({ ...body, application_type: "native", client_uri: "https://kite.example", ...(body.redirect_uris ? { redirect_uris: ["http://127.0.0.1/"] } : {}) }) });
  });
}

async function signInOnServer(page: Page, name: string) {
  await asApp(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("Homeserver").fill(SERVER);
  await page.getByRole("button", { name: "Continue", exact: true }).click({ timeout: 15_000 });
  const done = page.locator(".tab-bar, .recovery-key").first();
  for (let i = 0; i < 60 && !(await done.isVisible().catch(() => false)); i++) {
    const password = page.locator("input[name=password]");
    const approve = page.getByRole("button", { name: /approve|allow|continue/i }).first();
    if (await password.isVisible().catch(() => false)) {
      await page.locator("input[name=username]").fill(name);
      await password.fill(PASSWORD);
      await page.locator("form button[type=submit], form input[type=submit]").first().click();
    } else if (new URL(page.url()).port === "8010" && (await approve.isVisible().catch(() => false))) await approve.click().catch(() => undefined);
    await page.waitForTimeout(400);
  }
  await page.getByText("I've saved it").click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Done" }).click();
}

/** The same dice as in random.spec.ts. This server counts and orders things its own way, and what people see mustn't differ. */
const seeds = process.env.TUWUNEL_SEED ? process.env.TUWUNEL_SEED.split(",").map(Number) : [1, Date.now() % 100_000];
for (const [i, seed] of seeds.entries()) {
  test(i && !process.env.TUWUNEL_SEED ? "a new random session on Tuwunel ends with what's true" : `random session ${seed} on Tuwunel ends with what's true`, async ({ browser }) => {
    test.setTimeout(300_000);
    const name = uniqueName("rita");
    await createUser(name);
    const page = await newPage(browser);
    await signInOnServer(page, name);
    const world = await World.create(SERVER, name);
    await startRandomSession(page, world, seed);
  });
}

test("signs in, chats and calls on a Tuwunel server", async ({ browser }) => {
  test.setTimeout(150_000);
  const [aName, bName] = [uniqueName("tess"), uniqueName("umar")];
  await createUser(aName);
  await createUser(bName);
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signInOnServer(a, aName);
  await signInOnServer(b, bName);

  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.locator(".people-picker input").fill(`@${bName}:${SERVER}`);
  await a.locator(".people-picker .row", { hasText: bName }).first().click();
  await a.getByRole("button", { name: "Next" }).click();
  await a.getByLabel("Group name").fill("Kitchen");
  await a.getByRole("button", { name: "Create" }).click();
  await b.locator(".chat-row", { hasText: "Kitchen" }).click({ timeout: 20_000 });
  await b.getByRole("button", { name: /^Join/ }).click();
  await expect(b.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await send(a, "Hello from Tuwunel");
  await expect(message(b, "Hello from Tuwunel")).toBeVisible({ timeout: 15_000 });

  // Replies in a thread count apart from the chat, by what this server says is unread.
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Inbox/ }).click();
  await openMenuOf(b, "Hello from Tuwunel");
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  await send(b, "Hello from a thread");
  const thread = a.locator(".thread-row", { hasText: "Hello from Tuwunel" });
  await expect(thread).toContainText("Hello from a thread", { timeout: 15_000 });
  await expect(thread.locator(".badge")).toHaveText("1");
  await thread.click();
  await expect(a.locator(".info-pane .message", { hasText: "Hello from a thread" })).toBeVisible({ timeout: 15_000 });
  await expect(thread.locator(".badge")).toHaveCount(0, { timeout: 15_000 });
  for (const p of [a, b]) await p.locator(".info-pane").getByRole("button", { name: "Back" }).click();
  await a.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Chats/ }).click();

  await a.getByRole("button", { name: "Video call" }).click();
  await b.getByRole("button", { name: "Join", exact: true }).click({ timeout: 20_000 });
  await b.getByRole("button", { name: "Start video" }).click({ timeout: 20_000 });
  for (const p of [a, b]) {
    await expect(p.locator(".group-call header")).toContainText("2 participants");
    await expect(p.locator(".group-call header")).toContainText("encrypted");
    await expect.poll(() => p.locator(".group-call video").evaluateAll((v) => v.filter((x) => (x as HTMLVideoElement).videoWidth > 0 && (x as HTMLVideoElement).currentTime > 1).length), { timeout: 30_000 }).toBe(2);
    await hearsSomeone(p);
  }
  for (const p of [b, a]) await p.getByRole("button", { name: "Leave" }).last().click();

  // A direct chat rings, and ends for both when one hangs up.
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".dialog input").first().fill(`@${bName}:${SERVER}`);
  await a.locator(".dialog .row", { hasText: bName }).first().click();
  await expect(a.locator(".chat-header")).toContainText(bName, { timeout: 15_000 });
  await b.locator(".chat-row", { hasText: aName, hasNotText: "Kitchen" }).click({ timeout: 20_000 });
  await b.getByRole("button", { name: "Start chatting" }).click();
  await expect(b.locator(".composer")).toBeVisible({ timeout: 15_000 });
  await a.getByRole("button", { name: "Video call" }).click();
  await expect(a.locator(".call-peer")).toContainText("Ringing", { timeout: 15_000 });
  await b.getByRole("button", { name: "Accept" }).click({ timeout: 20_000 });
  for (const p of [a, b]) await expect.poll(() => p.locator(".group-call video").evaluateAll((v) => v.filter((x) => (x as HTMLVideoElement).currentTime > 1).length), { timeout: 30_000 }).toBe(2);
  for (const p of [a, b]) await hearsSomeone(p);
  await b.getByRole("button", { name: "End", exact: true }).click();
  for (const p of [a, b]) await expect(p.locator(".call-screen")).toHaveCount(0, { timeout: 10_000 });
  await expect(a.locator(".call-body").last()).toContainText("Outgoing video call");
});

test("a new device signs in by QR code on a Tuwunel server", async ({ browser }) => {
  test.setTimeout(120_000);
  const name = uniqueName("wren");
  await createUser(name);
  const old = await newPage(browser);
  await signInOnServer(old, name);
  await openLinkDevice(old);
  const page = await newPage(browser);
  await fakeCamera(page);
  await asApp(page);
  await openQrOnNewDevice(page, SERVER);
  await page.getByRole("button", { name: "Scan a code" }).click();
  await pointCamera(page, old);
  await old.getByLabel("Two-digit number").fill(await page.getByTestId("digits").innerText({ timeout: 20_000 }));
  const popup = old.context().waitForEvent("page");
  await old.getByRole("button", { name: "Continue", exact: true }).click({ timeout: 20_000 });
  const approval = await popup;
  for (let i = 0; i < 60 && !(await page.locator(".tab-bar").isVisible()); i++) {
    const password = approval.locator("input[name=password]");
    const go = approval.getByRole("button", { name: /approve|allow|continue/i }).first();
    if (await password.isVisible().catch(() => false)) {
      await approval.locator("input[name=username]").fill(name);
      await password.fill(PASSWORD);
      await approval.locator("form button[type=submit]").first().click();
    } else if (await go.isVisible().catch(() => false)) await go.click().catch(() => undefined);
    await page.waitForTimeout(400);
  }
  await expect(page.locator(".tab-bar")).toBeVisible();
  await expect(old.getByText("The new device is signed in")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Verify this device")).toHaveCount(0);
});

test("answers that aren't marked as threaded don't leave a chat unread on Tuwunel either", async ({ browser }) => {
  const name = uniqueName("vera");
  await createUser(name);
  const page = await newPage(browser);
  await signInOnServer(page, name);
  await strayAnswers(page, `@${name}:${SERVER}`, SERVER);
});

for (const creation of ["listed last", "left out"]) test(`a group can still be changed after a gap in its messages when its creation is ${creation}`, async ({ browser }) => {
  const [name, other] = [uniqueName("gail"), uniqueName("host")];
  await createUser(name);
  await createUser(other);
  const api = async (method: string, path: string, token: string | null, body?: unknown) =>
    (await fetch(`http://${SERVER}/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
  const { access_token: token } = await api("POST", "/login", null, { type: "m.login.password", identifier: { type: "m.id.user", user: other }, password: PASSWORD });
  // Made by someone else who named both as its creators, as bots do.
  const { room_id: id } = await api("POST", "/createRoom", token, { name: "Workshop", preset: "trusted_private_chat", invite: [`@${name}:${SERVER}`] });
  const page = await newPage(browser, { serviceWorkers: "block" });
  // The order is up to the server. This one lists the creation first, which hides the trouble.
  await page.route(/\/sync\?/, async (route) => {
    const res = await route.fetch().catch(() => null);
    if (!res?.ok()) return res ? route.fulfill({ response: res }).catch(() => undefined) : route.abort().catch(() => undefined);
    const body = await res.json() as { rooms?: { join?: Record<string, Record<string, { events?: { type: string }[] }>> } };
    for (const room of Object.values(body.rooms?.join ?? {})) for (const part of Object.values(room)) {
      const made = part?.events?.filter((e) => e.type === "m.room.create");
      if (made?.length) part.events = [...part.events!.filter((e) => e.type !== "m.room.create"), ...(creation === "left out" ? [] : made)];
    }
    await route.fulfill({ response: res, json: body }).catch(() => undefined);
  });
  await signInOnServer(page, name);
  await page.locator(".chat-row", { hasText: "Workshop" }).click({ timeout: 20_000 });
  await page.getByRole("button", { name: /^Join/ }).click();
  await expect(page.locator(".composer")).toBeVisible({ timeout: 15_000 });
  // What the app knows is saved after its first answer from the server, and then only every five minutes.
  await page.reload();
  await expect(page.locator(".chat-row", { hasText: "Workshop" })).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(3000);

  await page.goto("about:blank");
  for (let i = 0; i < 60; i++) await api("PUT", `/rooms/${encodeURIComponent(id)}/send/m.room.message/gap${i}`, token, { msgtype: "m.text", body: `Line ${i}` });
  await page.goto("/");
  // It opens at the first of them.
  await expect(page.locator(".unread-divider")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Line 0", { exact: true })).toBeVisible();
  await page.locator(".chat-peer").first().click();
  await expect(page.locator(".info-pane .row", { hasText: name })).toContainText("creator");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.locator(".row", { hasText: "History for new members" })).toBeVisible();
});

test("a thread has its own notifications on Tuwunel too", async ({ browser }) => {
  const a = await newPage(browser);
  const name = uniqueName("ida");
  await createUser(name);
  await signInOnServer(a, name);
  await threadLevels(a, `@${name}:${SERVER}`, SERVER);
});

test("a group has its own notifications on Tuwunel too", async ({ browser }) => {
  const a = await newPage(browser);
  const name = uniqueName("otto");
  await createUser(name);
  await signInOnServer(a, name);
  await chatLevels(a, `@${name}:${SERVER}`, SERVER);
});

test("older messages are there without a network on Tuwunel too", async ({ browser }) => {
  const name = uniqueName("nora");
  await createUser(name);
  const page = await newPage(browser);
  await signInOnServer(page, name);
  await longAgo(page, `@${name}:${SERVER}`, SERVER);
});

for (const cut of ["before the server has it", "before the answer", "before the news"] satisfies Cut[]) {
  test(`an app that's thrown away ${cut} doesn't hold up a thread on Tuwunel`, async ({ browser }) => {
    const name = uniqueName("cut");
    await createUser(name);
    const page = await newPage(browser);
    await signInOnServer(page, name);
    await cutOff(page, `@${name}:${SERVER}`, SERVER, cut, true);
  });
}

for (const receipts of ["on", "off"]) test(`a thread stays read once it was opened, with read receipts ${receipts}`, async ({ browser }) => {
  const [name, other] = [uniqueName("nell"), uniqueName("omar")];
  await Promise.all([createUser(name), createUser(other)]);
  const api = async (method: string, path: string, token: string | null, body?: unknown) =>
    (await fetch(`http://${SERVER}/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json() as Promise<Record<string, string>>;
  const { access_token: token } = await api("POST", "/login", null, { type: "m.login.password", identifier: { type: "m.id.user", user: other }, password: PASSWORD });
  const { room_id } = await api("POST", "/createRoom", token!, { name: "Parrots", preset: "private_chat", invite: [`@${name}:${SERVER}`] });
  let n = 0;
  const say = async (body: string, thread?: string) =>
    (await api("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/m.room.message/p${n++}`, token!, { msgtype: "m.text", body, ...(thread ? { "m.relates_to": { rel_type: "m.thread", event_id: thread } } : {}) })).event_id!;
  const a = await newPage(browser);
  await signInOnServer(a, name);
  if (receipts === "off") {
    await a.locator(".tab-bar").getByText("Settings").click();
    await a.locator(".row", { hasText: "Privacy" }).first().click();
    await a.getByRole("switch", { name: "Read receipts" }).click();
    await a.locator(".tab-bar").getByText("Chats").click();
  }
  await a.locator(".chat-row", { hasText: "Parrots" }).click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  const root = await say("What do we call it?");
  await say("Some ideas", root);
  await a.locator(".comments").click({ timeout: 15_000 });
  await a.locator(".info-pane .composer textarea").fill("The first one");
  await a.locator(".info-pane .composer textarea").press("Enter");
  await expect(a.locator(".info-pane .message", { hasText: "The first one" }).getByRole("img", { name: "Sent" })).toBeVisible();
  await a.waitForTimeout(1000);

  const inbox = a.locator(".tab-bar").getByRole("button", { name: /Inbox/ });
  await inbox.click();
  await a.locator(".chat").first().waitFor();
  for (let i = 0; i < 2; i++) (await a.locator(".composer").count()) && (await a.keyboard.press("Escape"));
  await expect(a.locator(".composer")).toHaveCount(0);
  await say("Parrot it is", root);
  await expect(inbox.locator(".badge")).toHaveText("1", { timeout: 15_000 });
  await a.getByRole("tab", { name: "Recent" }).click();
  const thread = a.locator(".thread-row", { hasText: "What do we call it?" });
  await expect(thread.locator(".badge")).toHaveText("1");
  await thread.click();
  await expect(a.locator(".info-pane .message", { hasText: "Parrot it is" })).toBeVisible();
  await expect(thread.locator(".badge")).toHaveCount(0, { timeout: 8000 });
  await expect(inbox.locator(".badge")).toHaveCount(0);
});

test("a message in the chat doesn't mark its threads as read", async ({ browser }) => {
  const name = uniqueName("wren");
  await createUser(name);
  const page = await newPage(browser);
  await signInOnServer(page, name);
  await threadsStay(page, `@${name}:${SERVER}`, SERVER);
});
test("the @ button leads through the mentions in a thread", async ({ browser }) => {
  const name = uniqueName("wren");
  await createUser(name);
  const page = await newPage(browser);
  await signInOnServer(page, name);
  await threadMentions(page, `@${name}:${SERVER}`, SERVER);
});

test("a message in an encrypted chat doesn't mark its threads as read either", async ({ browser }) => {
  test.setTimeout(150_000);
  const [aName, bName] = [uniqueName("wren"), uniqueName("lark")];
  await createUser(aName);
  await createUser(bName);
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signInOnServer(a, aName);
  await signInOnServer(b, bName);
  await threadsStayEncrypted(a, b, `@${aName}:${SERVER}`);
});

test("a thread opens at the first new reply after the app was away, whatever the server counts", async ({ browser }) => {
  test.setTimeout(150_000);
  const name = uniqueName("nina");
  await createUser(name);
  const page = await newPage(browser, { serviceWorkers: "block" });
  await canLeave(page);
  await signInOnServer(page, name);
  await threadWhileAway(page, `@${name}:${SERVER}`, SERVER);
});

for (const [title, play] of Object.entries(SCENES)) {
  test(`${title}, on Tuwunel`, async ({ browser }) => {
    test.setTimeout(150_000);
    const name = uniqueName("rita");
    await createUser(name);
    const page = await newPage(browser, { serviceWorkers: "block" });
    await signInOnServer(page, name);
    await play(await setScene(page, await World.create(SERVER, name)));
  });
}
