// Takes the pictures of the web app for the README, from made-up chats on the local homeserver.
// Needs `pnpm homeserver` and `pnpm build`. The iPhone pictures come from a simulator instead.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { preview } from "vite";

const tag = Date.now().toString(36);
const from = Date.now();
if (spawnSync("node", ["dev/seed.mjs", tag], { stdio: "inherit" }).status) process.exit(1);
const seeded = Date.now();

const server = await preview({ preview: { port: 5189, strictPort: true, host: "127.0.0.1" } });
const browser = await chromium.launch({ args: ["--mute-audio"] });
const context = await browser.newContext({ viewport: { width: 1360, height: 850 }, deviceScaleFactor: 2, locale: "en-GB", colorScheme: "light" });
const page = await context.newPage();
const converter = await browser.newPage();
// The seed writes everything within seconds. Spread it over the last hours, so the times look like a real day.
await page.addInitScript(([from, to]) => {
  const get = window.fetch;
  const back = (ts) => Math.round(to - 60_000 - ((to - ts) * 7 * 3600_000) / (to - from));
  window.fetch = async (...args) => {
    const res = await get(...args);
    if (!/json/.test(res.headers.get("content-type") ?? "")) return res;
    const text = (await res.text()).replace(/"origin_server_ts":\s*(\d+)/g, (all, ts) => (+ts >= from && +ts <= to ? `"origin_server_ts":${back(+ts)}` : all));
    const out = new Response(res.status === 204 ? null : text, { status: res.status, headers: res.headers });
    Object.defineProperty(out, "url", { value: res.url });
    return out;
  };
}, [from, seeded]);

await page.goto("http://127.0.0.1:5189/");
await page.getByRole("button", { name: "Sign in" }).click();
await page.getByLabel("Homeserver").fill("localhost");
await page.getByLabel(/^Username/).fill(`demo-${tag}`);
await page.locator("input[name=password]").fill("kite-dev-password");
await page.locator("form button[type=submit]").click();
await page.getByText("I've saved it").click({ timeout: 40_000 });
await page.getByRole("button", { name: "Done", exact: true }).click();
const chat = (name) => page.locator(".chat-row", { hasText: name }).first();
const shot = async (name) => {
  await page.mouse.move(680, 2);
  await page.waitForTimeout(1500);
  // Playwright writes no webp, so the browser converts the picture.
  const png = (await page.screenshot()).toString("base64");
  const webp = await converter.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
    canvas.getContext("2d").drawImage(img, 0, 0);
    return canvas.toDataURL("image/webp", 0.86).split(",")[1];
  }, png);
  writeFileSync(`docs/images/${name}.webp`, Buffer.from(webp, "base64"));
};
await chat("Tatras weekend").waitFor({ timeout: 30_000 });
const later = page.getByRole("button", { name: /Not now|Dismiss|Close/ }).first();
if (await later.isVisible().catch(() => false)) await later.click();

await chat("Tatras weekend").click();
await page.getByText("Which trail on Saturday?").first().waitFor();
await page.locator(".message", { hasText: "Food: tell me" }).getByText(/2 replies/).click();
await page.getByText("Vegetarian here.").last().waitFor();
await shot("web-chat");

await page.emulateMedia({ colorScheme: "dark" });
await page.locator(".tab-bar").getByText("Inbox").click();
await page.locator(".thread-row", { hasText: "Colour of the cupboards" }).click();
await page.getByText("Then I'll order two tins.").last().waitFor();
await shot("web-inbox-dark");

await browser.close();
await server.close();
process.exit(0);
