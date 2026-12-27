import { expect, test, type Page } from "@playwright/test";
import { newPage, send, signUp, startChat, uniqueName } from "./helpers";

test("a photo can be turned, cut and drawn on, and sent later", async ({ browser }) => {
  const a = await newPage(browser);
  await signUp(a, uniqueName("rosa"));
  await a.locator(".tab-bar").getByText("Settings").click();
  await a.locator(".row", { hasText: "Saved Messages" }).click();
  await expect(a.locator(".composer textarea")).toBeVisible({ timeout: 15_000 });
  // Blue on the left, green on the right.
  const picture = Buffer.from(await a.evaluate(() => {
    const c = Object.assign(document.createElement("canvas"), { width: 400, height: 200 });
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#0000ff";
    ctx.fillRect(0, 0, 200, 200);
    ctx.fillStyle = "#00ff00";
    ctx.fillRect(200, 0, 200, 200);
    return c.toDataURL("image/png").split(",")[1]!;
  }), "base64");
  await a.locator("input[type=file][accept*=image]").first().setInputFiles({ name: "flag.png", mimeType: "image/png", buffer: picture });
  await a.getByRole("button", { name: "Edit flag.png" }).click();
  const editor = a.locator(".editor");
  const canvas = editor.locator("canvas");
  await expect.poll(async () => { const b = await canvas.boundingBox(); return b && b.width / b.height; }).toBeCloseTo(2, 1);
  // Turned right, the blue half is on top.
  await editor.getByRole("button", { name: "Turn right" }).click();
  await expect.poll(async () => { const b = await canvas.boundingBox(); return b && b.width / b.height; }).toBeCloseTo(0.5, 1);
  // The lower edge goes up to the middle, which leaves the blue square.
  const b = (await canvas.boundingBox())!;
  await a.mouse.move(b.x + b.width / 2, b.y + b.height - 2);
  await a.mouse.down();
  await a.mouse.move(b.x + b.width / 2, b.y + b.height * 0.7, { steps: 4 });
  await a.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - 2, { steps: 4 });
  await a.mouse.up();
  await editor.getByRole("tab", { name: "Draw" }).click();
  await expect.poll(async () => { const s = await canvas.boundingBox(); return s && s.width / s.height; }).toBeCloseTo(1, 1);
  const s = (await canvas.boundingBox())!;
  const line = async (y: number) => {
    await a.mouse.move(s.x + s.width * 0.1, s.y + s.height * y);
    await a.mouse.down();
    await a.mouse.move(s.x + s.width * 0.9, s.y + s.height * y, { steps: 8 });
    await a.mouse.up();
  };
  await editor.getByRole("button", { name: "Thick" }).click();
  await line(0.5);
  await line(0.2);
  await editor.getByRole("button", { name: "Undo" }).click();
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/editor.png` });
  await editor.getByRole("button", { name: "Done" }).click();
  await expect(editor).toHaveCount(0);

  await a.getByLabel("Caption").fill("Half a flag");
  await a.locator(".caption-bar .send-btn").click({ button: "right" });
  await a.getByRole("menuitem", { name: "Schedule message" }).click();
  // The server says no at first. The photo has to stay, with a way to try again.
  // Playwright's WebKit doesn't show it requests that go through a service worker, so the page itself says no.
  await a.evaluate(() => {
    const real = window.fetch;
    window.fetch = async (input, init) => {
      if (!/\/delayed_event\//.test(String(input instanceof Request ? input.url : input))) return real(input, init);
      window.fetch = real;
      return Response.json({ errcode: "M_UNKNOWN", error: "Too far", "org.matrix.msc4140.errcode": "M_MAX_DELAY_EXCEEDED" }, { status: 400 });
    };
  });
  await a.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(a.locator(".dialog")).toHaveCount(0);
  await expect(a.locator(".upload-row")).toContainText("scheduling that far ahead", { timeout: 15_000 });
  await a.locator(".upload-row .retry").click();
  await expect(a.locator(".upload-row")).toHaveCount(0, { timeout: 15_000 });
  await expect(a.locator(".message")).toHaveCount(0);
  await a.getByRole("button", { name: "Attach" }).click();
  await a.getByRole("menuitem", { name: "Scheduled messages" }).click();
  await expect(a.locator(".dialog")).toContainText("Half a flag");
  await a.locator(".dialog").getByRole("button", { name: /send now/i }).click();
  await a.locator(".dialog").getByRole("button", { name: "Done" }).click();
  const img = a.locator(".message .media-tile img").first();
  await expect(img).toBeVisible({ timeout: 15_000 });
  // Blue with a red line across the middle, and nothing of the line that was undone.
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => {
    const c = Object.assign(document.createElement("canvas"), { width: el.naturalWidth, height: el.naturalHeight });
    const ctx = c.getContext("2d")!;
    ctx.drawImage(el, 0, 0);
    const at = (x: number, y: number) => { const [r, g, bl] = ctx.getImageData(x * c.width, y * c.height, 1, 1).data; return r! > 200 && bl! < 90 ? "red" : bl! > 200 && r! < 60 && g! < 60 ? "blue" : "other"; };
    return [Math.abs(c.width / c.height - 1) < 0.05, at(0.5, 0.5), at(0.5, 0.2), at(0.5, 0.9)];
  })).toEqual([true, "red", "blue", "blue"]);
});

test("photos sent together are one message: their thread, reactions and links work whichever photo they belong to", async ({ browser }) => {
  const [a, b] = [await newPage(browser), await newPage(browser)];
  const name = uniqueName("remy");
  await signUp(a, uniqueName("rosa"));
  await signUp(b, name);
  await startChat(a, b, name);
  const files = await a.evaluate(() => ["#c33", "#3c3", "#33c"].map((color) => {
    const c = Object.assign(document.createElement("canvas"), { width: 300, height: 200 });
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 300, 200);
    return c.toDataURL("image/png").split(",")[1]!;
  }));
  await a.locator("input[type=file][accept*=image]").first().setInputFiles(files.map((f, i) => ({ name: `${i}.png`, mimeType: "image/png", buffer: Buffer.from(f, "base64") })));
  await a.getByLabel("Caption").fill("Three of them");
  await a.locator(".caption-bar .send-btn").click();
  const album = (p: Page) => p.locator(".chat .message", { has: p.locator(".album") }).first();
  await expect(album(b)).toContainText("Three of them", { timeout: 20_000 });
  await expect(album(b).locator(".media-tile")).toHaveCount(3);

  // The answer belongs to the photo with the caption, which is the last one.
  await album(b).click({ button: "right" });
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  await send(b, "All three arrived");
  await expect(album(a).locator(".comments")).toContainText("1 reply", { timeout: 15_000 });
  await album(a).locator(".comments").click();
  const pane = a.locator(".info-pane");
  await expect(pane.locator(".message", { hasText: "All three arrived" })).toBeVisible({ timeout: 15_000 });
  await expect(pane.locator(".album .media-tile")).toHaveCount(3);
  await expect(pane.locator(".message")).toHaveCount(2);
  await a.waitForTimeout(500);
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/album-thread.png` });

  // The arrow keys go through the album and on to the photos among the replies, and no further.
  await pane.locator("input[type=file][accept*=image]").first().setInputFiles({ name: "answer.png", mimeType: "image/png", buffer: Buffer.from(files[0]!, "base64") });
  await a.locator(".caption-bar .send-btn").click();
  await expect(pane.locator(".media-tile")).toHaveCount(4, { timeout: 15_000 });
  await expect(a.locator(".upload-row")).toHaveCount(0, { timeout: 15_000 });
  // Until it's sent, a photo isn't among those the arrow keys go through.
  await expect(pane.locator(".checks.sending")).toHaveCount(0, { timeout: 15_000 });
  const count = a.locator(".viewer-count");
  await pane.locator(".album .media-tile").first().click();
  await expect(count).toHaveText("1 of 4");
  for (const n of [2, 3, 4, 4]) {
    await a.keyboard.press("ArrowRight");
    await expect(count).toHaveText(`${n} of 4`);
  }
  await a.keyboard.press("ArrowLeft");
  await expect(count).toHaveText("3 of 4");
  await a.getByRole("button", { name: "Previous" }).click();
  await expect(count).toHaveText("2 of 4");
  await a.keyboard.press("Escape");
  await expect(a.locator(".viewer")).toHaveCount(0);
  await pane.locator(".message", { hasNot: a.locator(".album") }).locator(".media-tile").click();
  await expect(count).toHaveText("4 of 4");
  await a.keyboard.press("Escape");
  // In the chat itself there are only the three.
  await a.locator(".chat .message .album .media-tile").first().click();
  await expect(count).toHaveText("1 of 3");
  await a.keyboard.press("ArrowRight");
  await expect(count).toHaveText("2 of 3");
  await a.keyboard.press("Escape");

  // From the thread back to the message, though it's the last photo that is linked.
  await pane.getByRole("button", { name: "Thread options" }).click();
  await a.getByRole("menuitem", { name: "Show in chat" }).click();
  await expect(a.locator(".message-slot[data-highlight] .album")).toBeVisible({ timeout: 10_000 });
  await album(a).click({ button: "right" });
  await expect(a.getByRole("menuitem", { name: "View thread" })).toBeVisible();
  await a.keyboard.press("Escape");

  await album(b).click({ button: "right" });
  await b.getByRole("button", { name: "React 👍" }).click();
  const thumb = (p: Page) => album(p).locator(".reaction");
  await expect(thumb(a)).toHaveText(/1/, { timeout: 15_000 });
  await thumb(a).click();
  await expect(thumb(b)).toHaveText(/2/, { timeout: 15_000 });
  await thumb(a).click();
  await expect(thumb(b)).toHaveText(/1/, { timeout: 15_000 });
});
