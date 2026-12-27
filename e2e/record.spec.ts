import { expect, test, type Page } from "@playwright/test";
import { hold, newPage, send, signUp, startChat, uniqueName } from "./helpers";

test.skip(({ browserName }) => browserName !== "chromium", "Only Chromium has a made-up microphone");
const phone = { viewport: { width: 402, height: 874 }, isMobile: true, hasTouch: true, permissions: ["microphone"] };

/** A finger that's quicker than the screen: it's already where it wants to be when the recording begins. */
const flick = (page: Page, how: "up" | "off") => page.locator(".mic-btn").evaluate(async (el, how) => {
  const { left, top } = el.getBoundingClientRect();
  const fire = (type: string, y: number) => {
    const t = { identifier: 1, target: el, clientX: left + 20, clientY: top + 20 - y };
    el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [t], changedTouches: [t] }));
  };
  fire("touchstart", 0);
  // The same delay as the recording's own, asked for right after it, so nothing is drawn in between.
  await new Promise<void>((done) => setTimeout(() => {
    if (how === "up") fire("touchmove", 140);
    fire("touchend", how === "up" ? 140 : 0);
    done();
  }, 190));
}, how);

test("a recording listens to a quick finger, and leaves the keyboard alone", async ({ browser }) => {
  const [aName, bName] = [uniqueName("lena"), uniqueName("milo")];
  const [a, b] = [await newPage(browser, phone), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await send(b, "Say something");
  const recorder = a.locator(".recorder");
  const field = a.locator(".composer textarea");
  const discard = async () => (await a.getByRole("button", { name: "Discard recording" }).tap(), await expect(recorder).toHaveCount(0));

  // Locked before the first frame of the recording was drawn.
  await flick(a, "up");
  await expect(recorder).toBeVisible();
  await expect(recorder).not.toHaveAttribute("data-held");
  await a.waitForTimeout(700);
  await expect(recorder).toBeVisible();
  await discard();
  // Let go just as early. Nothing may go on recording without a finger.
  await flick(a, "off");
  await a.waitForTimeout(500);
  await expect(recorder).toHaveCount(0);
  await expect(a.getByText("Hold longer to record")).toBeVisible();

  // The text field keeps the focus from beginning to end. Without it, iOS takes the keyboard away and brings it back.
  await field.tap();
  await a.evaluate(() => {
    const seen = ((window as any).blurs = [] as string[]);
    document.addEventListener("focusout", (e) => seen.push((e.target as Element).tagName), true);
  });
  const blurs = () => a.evaluate(() => (window as any).blurs as string[]);
  await hold(a.locator(".mic-btn"), 900, { up: 130 });
  await expect(recorder).toBeVisible();
  await expect(field).toBeFocused();
  await a.getByRole("button", { name: "Pause" }).tap();
  await a.getByRole("button", { name: "Resume" }).tap();
  // What's typed meanwhile would be lost behind the recording.
  await a.keyboard.type("x");
  await discard();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  await hold(a.locator(".mic-btn"), 1200);
  await expect(a.locator(".message .waveform")).toHaveCount(1, { timeout: 15_000 });
  await expect(field).toBeFocused();
  expect(await blurs()).toEqual([]);
  if (process.env.SHOTS) {
    await hold(a.locator(".mic-btn"), 900, { up: 130 });
    await a.waitForTimeout(400);
    await a.screenshot({ path: `${process.env.SHOTS}/rec.png` });
  }
});
