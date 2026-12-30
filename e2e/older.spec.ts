import { expect, test } from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";
import { message, newPage, openMenuOf, send, signUp, startChat, uniqueName } from "./helpers";

/**
 * Everything the last version left on the device still works after an update. `OLDER` is a build of that version:
 *   git archive v0.3.4 | tar -x -C /tmp/older && cd /tmp/older && pnpm install && pnpm vite build
 *   OLDER=/tmp/older/dist pnpm e2e older
 */
const older = process.env.OLDER;
test.skip(!older, "OLDER doesn't point to a build of an earlier version");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/json" };

/**
 * One address that first hands out the earlier version and then the new one, as a real server does when Kite is updated.
 * Everything that's stored belongs to the address, so the new version finds what the old one left.
 */
async function serve(current: string): Promise<{ origin: string; update: () => void; close: () => void }> {
  let updated = false;
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url!, current);
    if (updated) {
      return void fetch(current + pathname).then(async (r) => {
        const headers = Object.fromEntries(["content-type", "content-security-policy"].flatMap((h) => (r.headers.has(h) ? [[h, r.headers.get(h)!]] : [])));
        res.writeHead(r.status, headers).end(Buffer.from(await r.arrayBuffer()));
      }, () => res.writeHead(502).end());
    }
    const file = join(older!, pathname === "/" ? "index.html" : normalize(decodeURIComponent(pathname)));
    if (!existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, update: () => (updated = true), close: () => (server.closeAllConnections(), server.close()) };
}

test("an update keeps the account, keys, drafts, settings and unread messages", async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  const { origin, update, close } = await serve(new URL(baseURL!).origin);
  const [a, b] = [await newPage(browser, { serviceWorkers: "block", baseURL: origin }), await newPage(browser)];
  const asked: string[] = [];
  a.on("response", (r) => r.url().startsWith(`${origin}/assets/index-`) && asked.push(r.url()));
  const [alma, ben] = [uniqueName("alma"), uniqueName("ben")];
  await Promise.all([signUp(a, alma), signUp(b, ben)]);
  await startChat(a, b, ben);
  await send(a, "Secret one");
  await expect(message(b, "Secret one")).toBeVisible({ timeout: 20_000 });
  await send(b, "Secret two");
  await expect(message(a, "Secret two")).toBeVisible({ timeout: 20_000 });
  await openMenuOf(a, "Secret two");
  await a.getByRole("menuitem", { name: /^Reply/ }).first().click();
  await send(a, "Secret three");
  await expect(message(b, "Secret three")).toBeVisible({ timeout: 20_000 });
  await a.locator(".composer textarea").last().fill("Not finished yet");
  await a.keyboard.press("Escape");
  await expect(a.locator(".chat-row .preview").first()).toContainText("Not finished yet");
  // Something else than what's preset.
  await a.getByRole("button", { name: "Settings" }).first().click();
  await a.locator(".row", { hasText: "Notifications" }).first().click();
  await a.getByRole("switch", { name: "Message preview" }).click();
  await expect(a.getByRole("switch", { name: "Message preview" })).toHaveAttribute("aria-checked", "false");
  await a.waitForTimeout(1500);
  await a.goto("about:blank");
  await send(b, "While you were away");
  await expect(message(b, "While you were away").locator(".checks.sending")).toHaveCount(0, { timeout: 15_000 });

  const before = new Set(asked);
  update();
  asked.length = 0;
  await a.goto("/");
  await expect(a.locator(".chat-row", { hasText: ben })).toBeVisible({ timeout: 30_000 });
  // It really is another build.
  expect(asked.some((u) => !before.has(u)), "the new version runs").toBe(true);
  const row = a.locator(".chat-row", { hasText: ben });
  await expect(row.locator(".badge")).toHaveText("1", { timeout: 20_000 });
  await row.click();
  for (const text of ["Secret one", "Secret two", "Secret three", "While you were away"]) await expect(message(a, text)).toBeVisible({ timeout: 20_000 });
  await expect(a.locator(".composer textarea").last()).toHaveValue("Not finished yet");
  await a.locator(".composer textarea").last().press("Enter");
  await expect(message(b, "Not finished yet")).toBeVisible({ timeout: 20_000 });
  await send(b, "And back");
  await expect(message(a, "And back")).toBeVisible({ timeout: 20_000 });
  await a.getByRole("button", { name: "Settings" }).first().click();
  await a.locator(".row", { hasText: "Notifications" }).first().click();
  await expect(a.getByRole("switch", { name: "Message preview" })).toHaveAttribute("aria-checked", "false");
  close();
});
