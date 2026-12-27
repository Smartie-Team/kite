import { expect, test } from "@playwright/test";
import { message, newPage, send, signUp, uniqueName } from "./helpers";

const API = "http://localhost:8008/_matrix/client/v3";
async function call(method: string, path: string, token: string | null, body?: object): Promise<Record<string, string>> {
  const res = await fetch(API + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
  return (await res.json()) as Record<string, string>;
}

test("nothing goes out in the clear while the server hasn't said yet that a chat is encrypted", async ({ browser }) => {
  const name = uniqueName("nina");
  const a = await newPage(browser, { serviceWorkers: "block" });
  // The news that makes a chat an encrypted one never comes with the others.
  const strip = (part?: { events?: { type: string }[] }) => part?.events && (part.events = part.events.filter((e) => e.type !== "m.room.encryption"));
  let hidden = 0;
  await a.route(/\/client\/v3\/sync/, async (route) => {
    const res = await route.fetch().catch(() => null);
    if (!res) return route.abort().catch(() => undefined);
    // The page may close while the answer is still on its way.
    const text = await res.text().catch(() => null);
    if (text === null) return;
    if (!res.ok() || !text.includes("m.room.encryption\"")) return route.fulfill({ response: res, body: text }).catch(() => undefined);
    const body = JSON.parse(text) as { rooms?: Record<string, Record<string, Record<string, { events?: { type: string }[] }>>> };
    for (const kind of Object.values(body.rooms ?? {})) for (const room of Object.values(kind)) for (const part of Object.values(room)) strip(part);
    hidden++;
    return route.fulfill({ response: res, json: body }).catch(() => undefined);
  });
  const sent: string[] = [];
  const uploads: string[] = [];
  a.on("request", (r) => {
    if (/\/send\/m\.room\./.test(r.url())) sent.push(/\/send\/([^/]+)/.exec(r.url())![1]!);
    if (/\/media\/.*\/upload/.test(r.url()) && r.method() === "POST") uploads.push(r.headers()["content-type"] ?? "");
  });
  await signUp(a, name);
  const { access_token: bot } = await call("POST", "/register", null, { username: uniqueName("bot"), password: "correct horse battery", auth: { type: "m.login.dummy" } });
  const group = (title: string, encrypted: boolean) => call("POST", "/createRoom", bot!, { name: title, preset: "private_chat", invite: [`@${name}:localhost`], initial_state: encrypted ? [{ type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } }] : [] });
  const enter = async (title: string) => {
    await a.locator(".chat-row", { hasText: title }).click({ timeout: 15_000 });
    await a.getByRole("button", { name: /^(Accept|Join)/ }).click();
    await expect(a.locator(".composer textarea")).toBeVisible({ timeout: 15_000 });
  };
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const photo = async () => {
    await a.locator("input[type=file][accept*=image]").first().setInputFiles({ name: "dot.png", mimeType: "image/png", buffer: png });
    await a.locator(".caption-bar .send-btn").click();
    await expect(a.locator(".message .media-tile")).toBeVisible({ timeout: 15_000 });
    await expect(a.locator(".upload-row")).toHaveCount(0, { timeout: 15_000 });
  };

  await group("Secret", true);
  await enter("Secret");
  // The photo first: a file that went up in the clear couldn't be taken back.
  await photo();
  await send(a, "Between us");
  await expect(message(a, "Between us").getByRole("img", { name: "Sent" })).toBeVisible({ timeout: 15_000 });
  expect(hidden).toBeGreaterThan(0);
  expect(sent).toEqual(["m.room.encrypted", "m.room.encrypted"]);
  expect(uploads.length).toBeGreaterThan(0);
  expect(new Set(uploads)).toEqual(new Set(["application/octet-stream"]));

  // An open chat stays one.
  sent.length = 0;
  await group("Open to all", false);
  await enter("Open to all");
  await send(a, "Hello there");
  await expect(message(a, "Hello there").getByRole("img", { name: "Sent" })).toBeVisible({ timeout: 15_000 });
  expect(sent).toEqual(["m.room.message"]);
});
