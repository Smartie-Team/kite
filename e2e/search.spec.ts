import { expect, test, type Page } from "@playwright/test";
import { newPage, PASSWORD, send, signUp, startChat, uniqueName, message, openMenuOf } from "./helpers";

/** Nobody but the two people can look into an encrypted chat, so Kite has to read it itself, also far beyond what it has loaded. */
const LINES = 260;
const api = async (method: string, path: string, token?: string, body?: unknown) =>
  (await fetch(`http://localhost:8008/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json() as Promise<any>;

/** Everything that's written on the device and has these words in it, also as plain bytes. */
const written = (page: Page, text: string) => page.evaluate(async (text) => {
  const found: string[] = [];
  const has = (v: unknown): boolean => {
    if (typeof v === "string") return v.includes(text);
    if (v instanceof Uint8Array) return new TextDecoder("latin1").decode(v).includes(text);
    return !!v && typeof v === "object" && Object.values(v).some(has);
  };
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open(name!); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    for (const store of db.objectStoreNames) {
      const all = await new Promise<unknown[]>((ok, no) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
      if (all.some(has)) found.push(`${name}/${store}`);
    }
    db.close();
  }
  return [...found, ...Object.entries(localStorage).filter(([, v]) => v.includes(text)).map(([k]) => k)];
}, text);
const rowsIn = (page: Page) => page.evaluate(() => new Promise<number>((resolve) => {
  const open = indexedDB.open("kite-search", 1);
  open.onsuccess = () => {
    const count = open.result.transaction("rooms").objectStore("rooms").count();
    count.onsuccess = () => (open.result.close(), resolve(count.result));
  };
}));

test("an old message in an encrypted chat is found, stays unreadable on the disk, and is gone once it's deleted", async ({ browser }) => {
  test.setTimeout(240_000);
  const [ida, jon] = [uniqueName("ida"), uniqueName("jon")];
  const [a, b] = [await newPage(browser, { serviceWorkers: "block" }), await newPage(browser)];
  await Promise.all([signUp(a, ida), signUp(b, jon)]);
  await startChat(a, b, jon);
  await send(b, "We met at the old lighthouse");
  await send(b, "Bring the lighthouse keys, wrong chat");
  await send(b, "See you at the statoin at nine");
  await expect(message(a, "statoin")).toBeVisible({ timeout: 20_000 });
  await openMenuOf(b, "statoin");
  await b.getByRole("menuitem", { name: "Edit" }).click();
  const box = b.locator(".composer textarea").last();
  await expect(box).toHaveValue("See you at the statoin at nine");
  await box.fill("See you at the station at nine");
  await box.press("Enter");
  await expect(message(a, "station at nine")).toBeVisible({ timeout: 20_000 });

  const { access_token: token, user_id } = await api("POST", "/login", undefined, { type: "m.login.password", identifier: { type: "m.id.user", user: jon }, password: PASSWORD });
  const { joined_rooms } = await api("GET", "/joined_rooms", token);
  const rooms: string[] = [];
  for (const id of joined_rooms) if (Object.keys((await api("GET", `/rooms/${encodeURIComponent(id)}/joined_members`, token)).joined).length > 1) rooms.push(id);
  expect(rooms).toHaveLength(1);
  const room = encodeURIComponent(rooms[0]!);
  const line = (i: number) => api("PUT", `/rooms/${room}/send/m.room.message/x${i}`, token, { msgtype: "m.text", body: `Line ${i}` });
  for (let i = 0; i < LINES; i += 20) await Promise.all(Array.from({ length: 20 }, (_, k) => i + k < LINES - 1 && line(i + k)));
  await line(LINES - 1);
  expect(user_id).toContain(jon);

  // Nothing of it is in memory after a start.
  await a.reload();
  await expect(a.locator(".chat-row", { hasText: jon })).toContainText(`Line ${LINES - 1}`, { timeout: 30_000 });
  const search = a.getByPlaceholder("Search").first();
  const results = a.locator(".global-search .row");
  await search.fill("lighthouse");
  await expect(results.filter({ hasText: "We met at the old lighthouse" })).toBeVisible({ timeout: 40_000 });
  await expect(results.filter({ hasText: "wrong chat" })).toBeVisible();
  await expect(results.locator("mark").first()).toHaveText(/lighthouse/i);
  // In any order, and what it says after it was edited.
  await search.fill("nine station");
  await expect(results.filter({ hasText: "See you at the station at nine" })).toBeVisible({ timeout: 15_000 });
  await search.fill("statoin");
  await expect(a.locator(".global-search .empty")).toContainText("No results", { timeout: 15_000 });
  await search.fill("lighthouse");
  await results.filter({ hasText: "We met at the old lighthouse" }).click();
  await expect(a.locator(".chat .message", { hasText: "We met at the old lighthouse" })).toBeInViewport({ timeout: 20_000 });

  // It's all on the device now, but not for reading.
  await expect.poll(() => rowsIn(a), { timeout: 15_000 }).toBeGreaterThan(0);
  expect(await written(a, "lighthouse")).toEqual([]);

  // After another start it's there without a network.
  await a.reload();
  await expect(a.locator(".chat-row", { hasText: jon })).toBeVisible({ timeout: 30_000 });
  await a.context().setOffline(true);
  await search.fill("lighthouse");
  await expect(results.filter({ hasText: "wrong chat" })).toBeVisible({ timeout: 10_000 });
  await search.press("Escape");

  // Deleted while this device is away, and more was written than the server sends along.
  const wrong = await (async () => {
    let from = "";
    for (let i = 0; i < 20; i++) {
      const page = await api("GET", `/rooms/${room}/messages?dir=b&limit=100${from && `&from=${encodeURIComponent(from)}`}`, token);
      const secret = page.chunk.filter((e: any) => e.type === "m.room.encrypted" && e.sender === user_id && !e.content["m.relates_to"]);
      // The newest is the one about the station, then this one.
      if (secret.length >= 2) return secret[1].event_id as string;
      from = page.end;
    }
    throw new Error("Not found");
  })();
  await api("PUT", `/rooms/${room}/redact/${encodeURIComponent(wrong)}/gone`, token, {});
  for (let i = 0; i < 40; i++) await api("PUT", `/rooms/${room}/send/m.room.message/y${i}`, token, { msgtype: "m.text", body: `More ${i}` });
  await a.context().setOffline(false);
  await expect(a.locator(".chat-row", { hasText: jon })).toContainText("More 39", { timeout: 40_000 });
  await search.fill("lighthouse");
  await expect(results.filter({ hasText: "We met at the old lighthouse" })).toBeVisible({ timeout: 15_000 });
  await expect(results.filter({ hasText: "wrong chat" })).toHaveCount(0, { timeout: 15_000 });

  // Nothing of it stays behind.
  await search.press("Escape");
  await a.getByRole("button", { name: "Settings" }).first().click();
  await a.locator(".row", { hasText: "About" }).click();
  await a.locator(".row", { hasText: "Sign out" }).last().click({ timeout: 5_000 }).catch(async () => {
    await a.keyboard.press("Escape");
    await a.locator(".row", { hasText: "Sign out" }).last().click();
  });
  await a.locator(".dialog").getByRole("button", { name: "Sign out" }).click();
  await expect(a.getByRole("button", { name: "Create an account" })).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => rowsIn(a), { timeout: 10_000 }).toBe(0);
});
