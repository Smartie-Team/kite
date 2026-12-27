import { expect, test, type Page, type Route } from "@playwright/test";
import { message, newPage, PASSWORD, send, signUp, uniqueName } from "./helpers";

const API = "http://localhost:8008/_matrix/client/v3";
/** Answers with an error, as a server would. WebKit asks for permission first, and that has to be granted. */
const refuse = (status: number, body: object) => (r: Route) => r.fulfill({
  status: r.request().method() === "OPTIONS" ? 200 : status, contentType: "application/json", body: JSON.stringify(body),
  headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*, Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, PUT, POST, OPTIONS" },
});

/** Someone who talks to the server directly, so they can send what no app would. */
async function stranger(page: Page, user: string) {
  const call = async (method: string, path: string, token: string | null, body?: unknown) =>
    (await fetch(API + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json() as Promise<Record<string, string>>;
  const { access_token } = await call("POST", "/register", null, { username: uniqueName("odd"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { room_id } = await call("POST", "/createRoom", access_token!, { name: "Oddities", preset: "private_chat", invite: [`@${user}:localhost`] });
  let n = 0;
  await page.locator(".chat-row", { hasText: "Oddities" }).click({ timeout: 20_000 });
  await page.getByRole("button", { name: /^Join/ }).click();
  await expect(page.locator(".composer")).toBeVisible({ timeout: 15_000 });
  return (content: object, type = "m.room.message") => call("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/${type}/${Date.now()}${n++}`, access_token!, content);
}

test("a message with nonsense in it doesn't break the app", async ({ browser }) => {
  const a = await newPage(browser);
  const name = uniqueName("odd-a");
  await signUp(a, name);
  const say = await stranger(a, name);
  const text = { msgtype: "m.text", body: "Hello" };
  const { event_id } = await say(text);
  const odd: unknown[] = [{ a: 1 }, 7, null, [1], true];
  const fields: [object, string[]][] = [
    [text, ["body", "msgtype", "format", "formatted_body", "m.mentions", "m.relates_to", "app.kite.forwarded_from", "app.kite.moved_from"]],
    [{ msgtype: "m.audio", body: "a.ogg", url: "mxc://localhost/x", info: {}, "org.matrix.msc3245.voice": {} }, ["info", "org.matrix.msc1767.audio", "filename", "url", "file"]],
    [{ msgtype: "m.image", body: "a.png", url: "mxc://localhost/x", info: { w: 10, h: 10 } }, ["info", "filename", "url", "file", "body"]],
    [{ msgtype: "m.file", body: "a.txt", url: "mxc://localhost/x" }, ["info", "filename"]],
    [{ msgtype: "m.location", body: "Here", geo_uri: "geo:1,1" }, ["geo_uri", "org.matrix.msc3488.asset"]],
  ];
  for (const [base, names] of fields) for (const f of names) for (const v of odd) await say({ ...base, [f]: v });
  for (const v of odd) {
    await say({ ...text, "app.kite.forwarded_from": { name: v, user_id: v } });
    await say({ ...text, "app.kite.moved_from": { name: v, user_id: v, ts: v } });
    await say({ msgtype: "m.audio", body: "a.ogg", url: "mxc://localhost/x", "org.matrix.msc3245.voice": {}, "org.matrix.msc1767.audio": { waveform: v, duration: v } });
    await say({ ...text, format: "org.matrix.custom.html", formatted_body: v });
    await say({ ...text, "m.new_content": v, "m.relates_to": { rel_type: "m.replace", event_id } });
    await say({ "m.relates_to": { rel_type: "m.annotation", event_id, key: v } }, "m.reaction");
    await say({ "org.matrix.msc3381.poll.start": { question: v, answers: v, max_selections: v } }, "org.matrix.msc3381.poll.start");
    await say({ "org.matrix.msc3381.poll.start": { question: { body: v }, answers: [{ id: v, body: v }] } }, "org.matrix.msc3381.poll.start");
    await say({ body: v, url: v, info: v }, "m.sticker");
  }
  await say({ msgtype: "m.text", body: "The end" });
  await expect(message(a, "The end")).toBeVisible({ timeout: 40_000 });
  await expect(a.locator(".chat-row", { hasText: "The end" })).toBeVisible();
  await message(a, "The end").hover();
  for (let i = 0; i < 12; i++) {
    await a.mouse.wheel(0, -1500);
    await a.waitForTimeout(100);
  }
  await expect(a.getByText("Something broke")).toHaveCount(0);
  await expect(a.locator(".composer")).toBeVisible();
});

test("a reaction that couldn't be sent doesn't hold up the chat", async ({ browser }) => {
  const a = await newPage(browser, { serviceWorkers: "block" });
  const name = uniqueName("stuck");
  await signUp(a, name);
  const say = await stranger(a, name);
  await say({ msgtype: "m.text", body: "React to me" });
  await expect(message(a, "React to me")).toBeVisible({ timeout: 15_000 });
  let refused = 0;
  const no = refuse(403, { errcode: "M_FORBIDDEN", error: "No" });
  await a.route("**/send/m.reaction/**", (r) => (refused++, no(r)));
  await message(a, "React to me").hover();
  await message(a, "React to me").locator(".hover-react").click();
  await expect.poll(() => refused).toBeGreaterThan(0);
  await a.waitForTimeout(1500);
  await send(a, "Still goes out");
  await expect(message(a, "Still goes out").locator(".checks:not(.sending)")).toBeVisible({ timeout: 10_000 });
  await expect(a.getByText("Not sent. Tap to retry")).toHaveCount(0);
});

test("a message the server refuses is that message's problem alone", async ({ browser }) => {
  const a = await newPage(browser, { serviceWorkers: "block" });
  const name = uniqueName("refused");
  await signUp(a, name);
  const say = await stranger(a, name);
  await say({ msgtype: "m.text", body: "React to me" });
  await expect(message(a, "React to me")).toBeVisible({ timeout: 15_000 });
  const row = a.locator(".chat-row", { hasText: "Oddities" });
  await a.route("**/send/m.room.message/**", refuse(403, { errcode: "M_FORBIDDEN", error: "No" }));
  await send(a, "Refused");
  await expect(message(a, "Refused").getByText("Not sent. Tap to retry")).toBeVisible({ timeout: 10_000 });
  await expect(row.locator(".tick.failed")).toBeVisible();
  await a.unroute("**/send/m.room.message/**");

  await send(a, "The next one");
  await expect(message(a, "The next one").locator(".checks:not(.sending):not(.failed)")).toBeVisible({ timeout: 10_000 });
  await expect(message(a, "The next one").getByText("Not sent")).toHaveCount(0);
  await message(a, "React to me").hover();
  await message(a, "React to me").locator(".hover-react").click();
  await a.waitForTimeout(1500);
  await expect(message(a, "React to me").locator(".reaction")).toHaveCount(1);
  await expect(a.getByText(/blocked by other events/)).toHaveCount(0);
  await expect(row.locator(".tick.failed")).toBeVisible(); // It still needs someone to look after it.

  await message(a, "Refused").getByText("Not sent. Tap to retry").click();
  await expect(a.getByText("Not sent")).toHaveCount(0, { timeout: 10_000 });
  await expect(row.locator(".tick.failed")).toHaveCount(0);
});

test("when the server asks to sign in again, the device keeps its keys", async ({ browser }) => {
  const a = await newPage(browser);
  const name = uniqueName("soft");
  await signUp(a, name);
  const device = () => a.evaluate(() => (JSON.parse(localStorage.getItem("kite.accounts")!) as { deviceId: string }[])[0]!.deviceId);
  const before = await device();
  // Inside the page, because WebKit loses the long request when Playwright answers it.
  await a.evaluate(() => {
    const real = window.fetch;
    window.fetch = (input, init) => /\/sync\?/.test(String(input instanceof Request ? input.url : input))
      ? Promise.resolve(new Response(JSON.stringify({ errcode: "M_UNKNOWN_TOKEN", error: "Expired", soft_logout: true }), { status: 401, headers: { "Content-Type": "application/json" } }))
      : real(input, init);
  });
  await expect(a.getByText(/Your server ended the session/)).toBeVisible({ timeout: 60_000 });
  await a.reload();
  await expect(a.getByText(/Your server ended the session/)).toBeVisible();
  await a.getByRole("button", { name: "Sign in", exact: true }).click();
  await a.getByLabel(/^Username/).fill(name);
  await a.locator("input[name=password]").fill(PASSWORD);
  await a.locator("form button[type=submit]").click();
  await expect(a.getByRole("button", { name: /New message/ }).first()).toBeVisible({ timeout: 30_000 });
  expect(await device()).toBe(before);
  // Still a verified device: nothing asks for the recovery key.
  await a.waitForTimeout(3000);
  await expect(a.getByText("Use recovery key")).toHaveCount(0);
});

test("nothing is marked as read behind the passcode, and forgetting it doesn't open another account", async ({ browser }) => {
  const a = await newPage(browser);
  const name = uniqueName("lock");
  await signUp(a, name);
  const say = await stranger(a, name);
  await say({ msgtype: "m.text", body: "Before" });
  await expect(message(a, "Before")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(1000);
  await a.getByRole("button", { name: "Settings" }).first().click();
  await a.getByText("Privacy").first().click();
  await a.getByText("Passcode lock").click();
  await a.getByText("Set a passcode").click();
  await a.getByLabel("New passcode").fill("1234");
  await a.getByLabel("Repeat passcode").fill("1234");
  await a.getByLabel("Repeat passcode").press("Enter");
  await expect(a.locator(".dialog")).toHaveCount(0);
  const receipts: string[] = [];
  a.on("request", (r) => /\/receipt\/|\/read_markers/.test(r.url()) && receipts.push(r.url()));
  await a.keyboard.press("Escape");
  await a.getByRole("button", { name: "Chats" }).click();
  await a.locator(".chat-row", { hasText: "Oddities" }).click();
  await expect(message(a, "Before")).toBeVisible();
  await a.waitForTimeout(1500);
  receipts.length = 0;
  await a.keyboard.press("ControlOrMeta+l");
  await expect(a.getByText("Enter your passcode")).toBeVisible();
  await say({ msgtype: "m.text", body: "Behind the lock" });
  await a.waitForTimeout(3000);
  expect(receipts).toEqual([]);
  await a.getByLabel("Passcode").fill("1234");
  await a.getByRole("button", { name: "Unlock" }).click();
  await expect.poll(() => receipts.length, { timeout: 10_000 }).toBeGreaterThan(0);

  // With a second account, signing out of the first mustn't open it.
  await a.evaluate(() => {
    const all = JSON.parse(localStorage.getItem("kite.accounts")!) as object[];
    localStorage.setItem("kite.accounts", JSON.stringify([...all, { userId: "@other:localhost", deviceId: "X", baseUrl: "http://localhost:8008" }]));
  });
  await a.reload();
  await a.waitForTimeout(3000);
  await a.getByRole("button", { name: "Forgot passcode?" }).click();
  await expect(a.getByText(/stays locked until/)).toBeVisible();
  await a.locator(".dialog").getByRole("button", { name: "Sign out" }).click();
  await expect.poll(() => a.evaluate(() => localStorage.getItem("kite.accounts")).catch(() => ""), { timeout: 20_000 }).not.toContain(name);
  expect(await a.evaluate(() => (JSON.parse(localStorage.getItem("kite.lock")!) as { state: { hash: string | null } }).state.hash)).toBeTruthy();
});

const GIF = Buffer.from("R0lGODlhAQABAIAAAP8AAAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==", "base64");
test("what's meant to stay here stays here: keys of saved GIFs, the voice, and the place after sharing ends", async ({ browser }) => {
  const a = await newPage(browser, { geolocation: { latitude: 48.1, longitude: 17.1 }, permissions: ["geolocation", "microphone"] });
  await signUp(a, uniqueName("own"));
  await a.getByRole("button", { name: "Settings" }).first().click();
  await a.locator(".row", { hasText: "Saved Messages" }).click();
  await expect(a.locator(".composer")).toBeVisible({ timeout: 15_000 });
  const sent: { url: string; body: string }[] = [];
  a.on("request", (r) => r.method() === "PUT" && sent.push({ url: decodeURIComponent(r.url()), body: r.postData() ?? "" }));

  await a.locator("input[type=file][accept*=image]").first().setInputFiles({ name: "dot.gif", mimeType: "image/gif", buffer: GIF });
  await a.locator(".dialog").getByRole("button", { name: /^Send/ }).click();
  const gif = a.locator(".message.own").last();
  await expect(gif.locator(".checks")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(1500);
  await gif.locator(".bubble").click({ button: "right" });
  await a.getByRole("menuitem", { name: "Save GIF" }).click();
  await expect(a.getByText("GIF saved")).toBeVisible();
  expect(sent.filter((r) => r.url.includes("saved_gifs"))).toEqual([]);
  expect(await a.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("kite.savedGifs.")).length)).toBe(1);

  // "Only text", without a language model.
  await a.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("kite.settings") ?? '{"state":{},"version":2}') as { state: object };
    localStorage.setItem("kite.settings", JSON.stringify({ ...s, state: { ...s.state, voiceSend: "text", liveText: true } }));
  });
  await a.reload();
  await expect(a.locator(".composer")).toBeVisible({ timeout: 20_000 });
  const before = await a.locator(".message").count();
  await a.getByRole("button", { name: "Record voice message" }).click();
  await a.waitForTimeout(2000);
  await a.getByRole("button", { name: "Send recording" }).click();
  await expect(a.getByText(/can't turn speech into text yet/)).toBeVisible();
  expect(await a.locator(".message").count()).toBe(before);
  await a.getByRole("button", { name: "Discard recording" }).click();

  // Sharing twice, then stopping once.
  const share = async () => {
    await a.getByRole("button", { name: "Attach" }).click();
    await a.getByRole("menuitem", { name: "Location" }).click();
    await a.getByRole("button", { name: "Share live…" }).click();
    await a.getByRole("button", { name: "15 minutes" }).click();
    await expect(a.getByText("You're sharing your live location")).toBeVisible({ timeout: 15_000 });
    await a.waitForTimeout(1500);
  };
  await share();
  await share();
  await a.locator(".mini-player.live").getByRole("button").click();
  await expect(a.getByText("You're sharing your live location")).toHaveCount(0);
  await a.waitForTimeout(5500);
  sent.length = 0;
  for (let i = 1; i <= 3; i++) {
    await a.context().setGeolocation({ latitude: 48.1 + i / 100, longitude: 17.1 });
    await a.waitForTimeout(800);
  }
  expect(sent.filter((r) => /\/send\//.test(r.url))).toEqual([]);
});
