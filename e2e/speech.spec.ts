import { chromium, expect, test, type Browser, type BrowserContext } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hold, newPage, signUp, startChat, uniqueName } from "./helpers";

/** Real speech, made by the Mac and played into a fake microphone. Nothing is audible. */
const CACHE = "node_modules/.cache/kite-speech";
const SAID = { en: ["Samantha", "Hey, I am running about ten minutes late. Can you order me a coffee, please?"], ru: ["Milena", "Привет, я опаздываю минут на десять. Закажи мне, пожалуйста, кофе."] } as const;
const voice = (lang: keyof typeof SAID) => {
  mkdirSync(CACHE, { recursive: true });
  const file = join(process.cwd(), CACHE, `${lang}.wav`);
  if (!existsSync(file)) execFileSync("say", ["-v", SAID[lang][0], "-o", file, "--data-format=LEI16@48000", `[[slnc 1500]] ${SAID[lang][1]}`]);
  return file;
};
/** Models are fetched from the real address once, then come from a local copy. */
async function keepModels(ctx: BrowserContext) {
  await ctx.route("https://huggingface.co/**", async (route) => {
    const file = join(CACHE, route.request().url().split("/").at(-1)!);
    if (!existsSync(file)) writeFileSync(file, Buffer.from(await (await fetch(route.request().url())).arrayBuffer()));
    await route.fulfill({ body: readFileSync(file), headers: { "access-control-allow-origin": "*" } });
  });
}
const speaking = (lang: keyof typeof SAID): Promise<Browser> =>
  chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${voice(lang)}%noloop`, "--mute-audio"] });

test.skip(process.platform !== "darwin", "Needs the Mac's voices");

test("a voice message becomes text, while recording and after", async () => {
  test.setTimeout(150_000);
  const phone = { viewport: { width: 402, height: 874 }, isMobile: true, hasTouch: true, permissions: ["microphone"] };
  const russianPhone = { ...phone, locale: "ru-RU" };
  const [russian, english] = [await speaking("ru"), await speaking("en")];
  const [a, b] = [await newPage(russian, russianPhone), await newPage(english, phone)];
  for (const p of [a, b]) await keepModels(p.context());
  const [aName, bName] = [uniqueName("vera"), uniqueName("otto")];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);

  // The first time, it asks before downloading anything. What was said meanwhile isn't lost.
  await hold(a.locator(".mic-btn"), 700, { up: 130 });
  await a.getByRole("button", { name: /Write this out as text/ }).click();
  await a.getByRole("button", { name: "Download", exact: true }).click();
  await expect(a.locator(".live-text")).toContainText(/опазд.*кофе/i, { timeout: 60_000 });
  await expect(a.getByRole("button", { name: "Language" })).toHaveText("Russian");
  await a.screenshot({ path: "test-results/live.png" });
  // Another language rewrites what was said so far, also when nobody is speaking any more.
  const language = async (name: string) => (await a.getByRole("button", { name: "Language" }).click(), await a.getByRole("menuitem", { name }).click());
  await a.waitForTimeout(6000);
  await language("English");
  await expect(a.locator(".live-text")).not.toContainText(/[а-я]/i, { timeout: 8_000 });
  await language("Russian");
  await expect(a.locator(".live-text")).toContainText(/опазд.*кофе/i, { timeout: 8_000 });
  await a.getByRole("radio", { name: "Text" }).click();
  await a.getByRole("button", { name: "Send recording" }).click();
  await expect(b.locator(".message .bubble").last()).toContainText(/Привет.*опазд/, { timeout: 15_000 });
  await expect(a.locator(".recorder")).toHaveCount(0);

  // A voice message, read by someone who has no model yet.
  await hold(a.locator(".mic-btn"), 700, { up: 130 });
  await expect(a.locator(".live-text")).toContainText(/кофе/i, { timeout: 30_000 });
  await a.getByRole("radio", { name: "Voice" }).click();
  await a.getByRole("button", { name: "Send recording" }).click();
  await b.getByRole("button", { name: "Show as text" }).click({ timeout: 15_000 });
  await b.getByRole("button", { name: "Download", exact: true }).click();
  await expect(b.locator(".transcript")).toContainText(/Привет.*опазд.*кофе/, { timeout: 60_000 });
  await b.screenshot({ path: "test-results/transcript.png" });
  await b.getByRole("button", { name: "Hide text" }).click();
  await expect(b.locator(".transcript")).toHaveCount(0);

  // Another language, corrected by hand before sending.
  await hold(b.locator(".mic-btn"), 700, { up: 130 });
  await expect(b.locator(".live-text")).toContainText(/coffee/i, { timeout: 30_000 });
  await b.locator(".live-text").click();
  await expect(b.getByRole("textbox", { name: "Message" })).toHaveValue(/running about.*coffee/i, { timeout: 15_000 });
  await b.screenshot({ path: "test-results/edit.png" });
  // The recording waits next to the corrected text, and both go out as one message.
  await b.getByRole("textbox", { name: "Message" }).fill("Running late, coffee please");
  await expect(b.getByText("sent together with the text")).toBeVisible();
  await b.getByRole("button", { name: "Send", exact: true }).click();
  const corrected = a.locator(".message", { hasText: "Running late, coffee please" });
  await expect(corrected.locator(".waveform")).toBeVisible({ timeout: 15_000 });

  // Voice and words as one message. The other side needs no model to read it, and sees each word as it's said.
  await hold(a.locator(".mic-btn"), 700, { up: 130 });
  await expect(a.locator(".live-text")).toContainText(/кофе/i, { timeout: 30_000 });
  await a.getByRole("radio", { name: "Both" }).click();
  await a.screenshot({ path: "test-results/both-recording.png" });
  await a.getByRole("button", { name: "Send recording" }).click();
  const both = b.locator(".message").last();
  await expect(both.locator(".transcript")).toContainText(/Привет.*опазд.*кофе/, { timeout: 20_000 });
  await expect(both.locator(".waveform")).toBeVisible();
  await expect(both.getByRole("button", { name: "Show as text" })).toHaveCount(0);
  await both.getByRole("button", { name: "Play" }).click();
  await expect(both.locator("[data-said]")).toHaveCount(1, { timeout: 10_000 });
  await b.screenshot({ path: "test-results/both.png" });

  // While a message is being written out, someone starts to speak. That goes first, and the message is written out after it.
  await hold(a.locator(".mic-btn"), 6000, { up: 130 });
  await a.getByRole("radio", { name: "Voice" }).click();
  await a.getByRole("button", { name: "Send recording" }).click();
  await b.getByRole("button", { name: "Show as text" }).last().click({ timeout: 15_000 });
  await hold(b.locator(".mic-btn"), 700, { up: 130 });
  await expect(b.locator(".live-text")).toContainText(/coffee/i, { timeout: 30_000 });
  await b.getByRole("button", { name: "Discard recording" }).click();
  await expect(b.locator(".transcript").last()).toContainText(/Привет.*опазд.*кофе/, { timeout: 30_000 });

  // The sound doesn't get through while recording, as on an iPhone that holds it back. The words come from the recording.
  await a.evaluate(() => (AudioWorklet.prototype.addModule = () => Promise.reject(new Error("Not now"))));
  await hold(a.locator(".mic-btn"), 6000, { up: 130 });
  await a.getByRole("radio", { name: "Text" }).click();
  await a.getByRole("button", { name: "Send recording" }).click();
  await expect(b.locator(".message .bubble").last()).toContainText(/^Привет.*опазд/, { timeout: 20_000 });
  await Promise.all([russian.close(), english.close()]);
});
