import { expect, test, type Browser, type Page } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { asIphone, asked } from "./ios";

/** Behaves as Telegram's AttachmentContainer and MediaPickerScreen do. */
async function inChat(browser: Browser, phone: Parameters<typeof asIphone>[1] = {}): Promise<Page> {
  const a = await newPage(browser);
  await asIphone(a, phone);
  await signUp(a, uniqueName("petra"));
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.getByRole("button", { name: "Skip" }).click();
  await a.getByLabel("Group name").fill("Pictures");
  await a.getByRole("button", { name: "Create", exact: true }).click();
  await expect(a.locator(".composer textarea").last()).toBeVisible({ timeout: 15_000 });
  return a;
}
const attach = async (a: Page) => {
  await a.getByRole("button", { name: "Attach", exact: true }).click();
  await a.waitForTimeout(450);
};
/** One finger along these points, letting go after the last without a stop unless `rest` is set. */
const finger = (a: Page, on: string, points: [number, number][], { steps = 10, rest = 0 } = {}) =>
  a.locator(on).first().evaluate(async (root, { points, steps, rest }) => {
    const el = document.elementFromPoint(...points[0]!) ?? root;
    const fire = (type: string, [x, y]: [number, number]) => {
      const t = { identifier: 1, target: el, clientX: x, clientY: y };
      el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [t], changedTouches: [t] }));
    };
    fire("touchstart", points[0]!);
    for (let k = 1; k < points.length; k++) for (let i = 1; i <= steps; i++) {
      await new Promise((r) => setTimeout(r, 16));
      const [p, q] = [points[k - 1]!, points[k]!];
      fire("touchmove", [p[0] + ((q[0] - p[0]) * i) / steps, p[1] + ((q[1] - p[1]) * i) / steps]);
    }
    await new Promise((r) => setTimeout(r, rest));
    fire("touchend", points.at(-1)!);
  }, { points, steps, rest });
const top = async (a: Page) => (await a.locator(".attach-sheet").boundingBox())!.y;
const footEnd = async (a: Page) => { const b = (await a.locator(".attach-foot").boundingBox())!; return b.y + b.height; };

test("the paperclip opens the photo library over the chat, and a finger makes it taller, scrolls it and closes it", async ({ browser }) => {
  const a = await inChat(browser);
  const { width, height } = a.viewportSize()!;
  await attach(a);
  // A quarter of the screen stays with the chat, and the row below stays on the screen.
  expect(Math.abs((await top(a)) - height * 0.2488)).toBeLessThan(3);
  expect(Math.abs((await footEnd(a)) - height)).toBeLessThan(2);
  await expect(a.locator(".pick[data-id] img").first()).toBeVisible();
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/attach-rest.png` });

  // Up: first it grows, then the same finger scrolls the photos.
  await finger(a, ".photo-grid", [[width / 2, height * 0.8], [width / 2, height * 0.8 - 500]], { rest: 150 });
  await expect.poll(() => top(a)).toBeLessThan(80);
  expect(Math.abs((await footEnd(a)) - height)).toBeLessThan(2);
  expect(await a.locator(".photo-grid").evaluate((e) => e.scrollTop)).toBeGreaterThan(100);
  // Down in a scrolled list is only for the list.
  await finger(a, ".photo-grid", [[width / 2, 300], [width / 2, 500]], { rest: 150 });
  expect(await top(a)).toBeLessThan(80);
  // From its top it goes back to rest, and from there it closes.
  await a.locator(".photo-grid").evaluate((e) => (e.scrollTop = 0));
  await finger(a, ".photo-grid", [[width / 2, 300], [width / 2, 460]], { rest: 150 });
  await expect.poll(async () => Math.abs((await top(a)) - height * 0.2488)).toBeLessThan(3);
  await finger(a, ".photo-grid", [[width / 2, 400], [width / 2, 520]], { rest: 150 });
  await expect(a.locator(".attach-sheet")).toHaveCount(0);
});

test("photos are chosen by their circles or by sliding over them, and go out in that order with a caption", async ({ browser }) => {
  const a = await inChat(browser);
  await a.locator(".composer textarea").last().fill("From the");
  await attach(a);
  await a.getByRole("button", { name: "Choose photo 3" }).click();
  await a.getByRole("button", { name: "Choose photo 1", exact: true }).click();
  await expect(a.locator('.pick[data-id="p-2/L0/001"] .choice')).toHaveText("1");
  await expect(a.locator('.pick[data-id="p-0/L0/001"] .choice')).toHaveText("2");
  // The first one goes, and the other moves up.
  await a.getByRole("button", { name: "Choose photo 3" }).click();
  await expect(a.locator('.pick[data-id="p-0/L0/001"] .choice')).toHaveText("1");
  // Slide over the second row: photos 3 to 5, the last of them a video.
  const cell = async (i: number): Promise<[number, number]> => { const b = (await a.locator(`.pick[data-id="p-${i}/L0/001"]`).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  await finger(a, ".photo-grid", [await cell(2), await cell(4)]);
  await expect(a.locator(".pick[data-on]")).toHaveCount(4);
  await finger(a, ".photo-grid", [await cell(4), await cell(3)]);
  await expect(a.locator(".pick[data-on]")).toHaveCount(2);
  await expect(a.locator(".attach-tabs")).toHaveCSS("opacity", "0");
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/attach-chosen.png` });

  // What is chosen, as the message will look. A held photo moves.
  await a.getByRole("button", { name: "Show the 2 chosen" }).click();
  await expect(a.locator(".chosen-tile")).toHaveCount(2);
  const tile = async (i: number): Promise<[number, number]> => { const b = (await a.locator(".chosen-tile").nth(i).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  const [from, to] = [await tile(0), await tile(1)];
  await a.evaluate(async ({ from, to }) => {
    const el = document.elementFromPoint(from[0]!, from[1]!)!;
    const fire = (type: string, x: number, y: number) => el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [{ clientX: x, clientY: y }], changedTouches: [{ clientX: x, clientY: y }] }));
    fire("touchstart", from[0]!, from[1]!);
    await new Promise((r) => setTimeout(r, 350));
    fire("touchmove", to[0]!, to[1]!);
    await new Promise((r) => setTimeout(r, 50));
    fire("touchend", to[0]!, to[1]!);
  }, { from, to });
  await expect(a.locator(".chosen-tile").first()).toHaveAttribute("data-tile-id", "p-2/L0/001");
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/attach-order.png` });

  await expect(a.getByLabel("Caption")).toHaveValue("From the");
  // The keyboard takes the lower part of the screen: the sheet gets its full height, and the caption lies above the keys.
  await a.getByLabel("Caption").focus();
  await a.evaluate(() => window.dispatchEvent(Object.assign(new Event("keyboardWillShow"), { keyboardHeight: 336 })));
  await expect.poll(() => top(a)).toBeLessThan(80);
  const field = (await a.getByLabel("Caption").boundingBox())!;
  expect(field.y + field.height).toBeLessThanOrEqual(a.viewportSize()!.height - 336);
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/attach-keyboard.png` });
  await a.evaluate(() => window.dispatchEvent(new Event("keyboardWillHide")));
  await a.getByLabel("Caption").fill("From the lake");
  await a.getByRole("button", { name: "Send", exact: true }).last().click();
  await expect(a.locator(".message .album img, .message .media-tile img")).toHaveCount(2, { timeout: 20_000 });
  await expect(a.locator(".message", { hasText: "From the lake" })).toBeVisible({ timeout: 20_000 });
  await expect(a.locator(".upload-row")).toHaveCount(0, { timeout: 20_000 });
  await expect(a.locator(".composer textarea").last()).toHaveValue("");
  expect((await asked(a, "photoExport")).map((o) => o.id)).toEqual(["p-2/L0/001", "p-0/L0/001"]);
});

test("a tap shows a photo on the whole screen, where it can be chosen or sent", async ({ browser }) => {
  const a = await inChat(browser);
  await attach(a);
  await a.getByRole("button", { name: "Open photo 2", exact: true }).click();
  const pager = a.locator(".pager");
  await expect(pager.locator('[data-photo="p-1/L0/001"]')).toBeInViewport();
  await a.waitForTimeout(350);
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/attach-pager.png` });
  await pager.locator(".pager-strip").evaluate((e) => e.scrollBy({ left: e.clientWidth, behavior: "instant" }));
  await expect(pager.locator('[data-photo="p-2/L0/001"]')).toBeInViewport();
  // An edited photo is chosen by itself, and shows its new shape everywhere.
  await pager.getByRole("button", { name: "Edit this photo" }).click();
  await a.locator(".editor").getByRole("button", { name: "Square" }).click();
  await a.waitForTimeout(250);
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/attach-editor.png` });
  await a.locator(".editor").getByRole("button", { name: "Done" }).click();
  await expect(a.locator(".editor")).toHaveCount(0);
  await expect.poll(() => pager.locator('[data-photo="p-2/L0/001"]').evaluate((e) => Math.round(e.clientWidth - e.clientHeight))).toBe(0);
  await expect(pager.getByRole("button", { name: "Choose this one" })).toHaveAttribute("aria-pressed", "true");
  await pager.getByRole("button", { name: "Back to all photos" }).click();
  await expect(pager).toHaveCount(0);
  await expect(a.locator('.pick[data-id="p-2/L0/001"] .choice')).toHaveText("1");
  // Pulling the sheet down now asks first. Here the answer is yes.
  const { width } = a.viewportSize()!;
  await finger(a, ".photo-grid", [[width / 2, 400], [width / 2, 560]], { rest: 150 });
  await expect(a.locator(".attach-sheet")).toHaveCount(0);
  expect((await asked(a, "confirm")).at(-1)).toMatchObject({ title: "Discard what you chose?" });
  // With none chosen, the one on the screen goes out.
  await attach(a);
  await a.getByRole("button", { name: "Open photo 1", exact: true }).click();
  await a.locator(".pager").getByRole("button", { name: "Send", exact: true }).click();
  await expect(a.locator(".message .media-tile img").first()).toBeVisible({ timeout: 20_000 });
  expect((await asked(a, "photoExport")).map((o) => o.id)).toEqual(["p-2/L0/001", "p-0/L0/001"]);
});

test("a library of any size scrolls, albums open, and photos go out as files", async ({ browser }) => {
  const a = await inChat(browser, { photos: 60_000 });
  await attach(a);
  await finger(a, ".photo-grid", [[200, 700], [200, 300]]);
  await a.locator(".photo-grid").evaluate((e) => (e.scrollTop = e.scrollHeight));
  await expect(a.getByRole("button", { name: "Choose video 60000" })).toBeVisible();
  expect(await a.locator(".pick").count()).toBeLessThan(80);
  await a.getByRole("button", { name: "Album: Recents" }).click();
  await a.getByRole("menuitem", { name: "Holidays" }).click();
  await expect(a.getByRole("button", { name: "Album: Holidays" })).toBeVisible();
  await expect.poll(async () => (await asked(a, "photoPage")).at(-1)!.album).toBe("a1");
  await a.getByRole("button", { name: "Choose photo 1", exact: true }).click();
  await a.getByRole("button", { name: "Options" }).click();
  await a.getByRole("menuitem", { name: "Send as a file" }).click();
  await expect(a.locator(".message .file-name", { hasText: "IMG_0.jpg" })).toBeVisible({ timeout: 20_000 });
  expect((await asked(a, "photoExport")).at(-1)).toMatchObject({ original: true });

  // It's on the server now, so it can go out again without an upload.
  await attach(a);
  await a.locator(".attach-tabs").getByRole("button", { name: "File" }).click();
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/attach-files.png` });
  await a.locator(".files-page .row", { hasText: "IMG_0.jpg" }).click();
  await a.getByLabel("Caption").fill("The same again");
  await a.getByRole("button", { name: "Send", exact: true }).last().click();
  await expect(a.locator(".message", { hasText: "The same again" }).locator(".file-name")).toHaveText("IMG_0.jpg", { timeout: 15_000 });
  expect(await asked(a, "photoExport")).toHaveLength(1);
});

test("without access it says what to do, and with access to some it lets people add more", async ({ browser }) => {
  const a = await inChat(browser, { access: "none" });
  await attach(a);
  await expect(a.getByText("Your photos, right here")).toBeVisible();
  await a.getByRole("button", { name: "Choose without access" }).click();
  expect((await asked(a, "pickFiles")).at(-1)).toMatchObject({ source: "photos" });
  await a.evaluate(() => {
    (window as unknown as { phone: { access: string; photos: number } }).phone.access = "some";
    (window as unknown as { phone: { access: string; photos: number } }).phone.photos = 2;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(a.locator(".pick[data-id]")).toHaveCount(2);
  await a.getByRole("button", { name: "Manage" }).click();
  await a.getByRole("menuitem", { name: "Choose more photos" }).click();
  await a.evaluate(() => {
    (window as unknown as { phone: { photos: number } }).phone.photos = 3;
    (window as unknown as { tell(e: string, d: unknown): void }).tell("photosChanged", {});
  });
  await expect(a.locator(".pick[data-id]")).toHaveCount(3);
});

test("the first cell shows what the camera sees, once it may, and lets go of it afterwards", async ({ browser }) => {
  const count = (a: Page) => a.evaluate(() => {
    const w = window as unknown as { streams: MediaStream[] };
    return { asked: w.streams.length, running: w.streams.filter((s) => s.getTracks().some((t) => t.readyState === "live")).length };
  });
  const camera = async (a: Page) => a.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 240 });
    const ctx = canvas.getContext("2d")!;
    setInterval(() => ((ctx.fillStyle = `hsl(${(Date.now() / 20) % 360} 60% 50%)`), ctx.fillRect(0, 0, 320, 240)), 60);
    const streams: MediaStream[] = [];
    Object.assign(window, { streams });
    // Kite's own web view plays without a touch. This browser now and then refuses.
    const play = HTMLVideoElement.prototype.play;
    HTMLVideoElement.prototype.play = function () { return play.call(this).catch((e: DOMException) => { if (e.name !== "NotAllowedError") throw e; }); };
    // On the prototype, as WebKit may throw away the object itself, and what was changed on it.
    MediaDevices.prototype.getUserMedia = async () => (streams.push(canvas.captureStream(10)), streams.at(-1)!);
  });
  const a = await inChat(browser, { camera: true });
  await camera(a);
  await attach(a);
  await expect(a.locator(".pick-camera .pick-live[data-on]")).toBeVisible();
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/attach-live.png` });
  expect(await count(a)).toEqual({ asked: 1, running: 1 });
  // A photo in front of it covers the cell.
  await a.locator(".pick-open").first().click();
  await expect.poll(async () => (await count(a)).running).toBe(0);
  await a.keyboard.press("Escape");
  await expect(a.locator(".pick-camera .pick-live[data-on]")).toBeVisible();
  await a.locator(".attach-sheet").getByRole("button", { name: "Close" }).click();
  await expect.poll(async () => (await count(a)).running).toBe(0);

  // Without a yes from before, there's no question either.
  const b = await inChat(browser);
  await camera(b);
  await attach(b);
  await expect(b.locator(".pick-camera svg")).toBeVisible();
  await b.waitForTimeout(500);
  expect(await count(b)).toEqual({ asked: 0, running: 0 });
});
