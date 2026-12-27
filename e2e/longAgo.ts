import { expect, type Page } from "@playwright/test";
import { message, PASSWORD, uniqueName } from "./helpers";

const ALL = 260;

/** Reads far back without a network, and then goes on with it. */
export async function longAgo(a: Page, me: string, server: string): Promise<void> {
  const call = async (method: string, path: string, token: string | null, body?: unknown) =>
    (await fetch(`http://${server}/_matrix/client/v3${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json() as Promise<Record<string, string>>;
  const { access_token: bot } = await call("POST", "/register", null, { username: uniqueName("bot"), password: PASSWORD, auth: { type: "m.login.dummy" } });
  const { room_id } = await call("POST", "/createRoom", bot!, { name: "Long story", preset: "public_chat", invite: [me] });
  for (let i = 0; i < ALL; i++) await call("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/m.room.message/${i}`, bot!, { msgtype: "m.text", body: `Part ${i}.` });
  const row = a.locator(".chat-row", { hasText: "Long story" });
  await row.click({ timeout: 20_000 });
  await a.getByRole("button", { name: /^Join/ }).click();
  await expect(message(a, `Part ${ALL - 1}.`)).toBeVisible({ timeout: 15_000 });
  const kept = () => a.evaluate((id) => new Promise<number>((resolve) => {
    const open = indexedDB.open("kite-history", 1);
    open.onsuccess = () => {
      const all = open.result.transaction("rooms").objectStore("rooms");
      const keys = all.getAllKeys();
      keys.onsuccess = () => {
        const key = keys.result.find((k) => (k as string[])[1] === id);
        if (!key) return (open.result.close(), resolve(0));
        const one = all.get(key);
        one.onsuccess = () => (open.result.close(), resolve((one.result as { events: unknown[] }).events.length));
      };
    };
    open.onupgradeneeded = () => open.transaction!.abort();
    open.onerror = () => resolve(0);
  }), room_id!);
  await expect.poll(kept, { timeout: 40_000 }).toBeGreaterThan(120);

  const seen = new Set<number>();
  const list = a.locator(".timeline").first();
  const back = async (until: () => boolean, steps: number) => {
    for (let i = 0; i < steps && !until(); i++) {
      for (const t of await a.locator(".message").allInnerTexts()) seen.add(Number(/Part (\d+)\./.exec(t)?.[1]));
      await list.evaluate((el) => el.scrollBy(0, -4000));
      await a.waitForTimeout(150);
    }
  };
  // The list of chats is saved after the first answer from the server, and then every five minutes.
  await a.reload();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await a.waitForTimeout(3000);
  await a.context().setOffline(true);
  await a.reload();
  await row.click({ timeout: 20_000 });
  await expect(message(a, `Part ${ALL - 1}.`)).toBeVisible({ timeout: 15_000 });
  await back(() => seen.has(ALL - 120), 40);
  expect(seen.has(ALL - 120)).toBe(true);

  // Back online it goes on from there, without a hole and without anything twice.
  await a.context().setOffline(false);
  await back(() => seen.has(0), 120);
  expect([...seen].filter((n) => !Number.isNaN(n)).length).toBe(ALL);
  const shown = (await a.locator(".message").allInnerTexts()).map((t) => Number(/Part (\d+)\./.exec(t)?.[1]));
  expect(shown).toEqual(shown.map((_, i) => shown[0]! + i));
}
