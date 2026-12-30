import { expect, test, type Page } from "@playwright/test";
import { hold, message, newPage, send, signIn, signUp, startChat, uniqueName, openMenuOf } from "./helpers";
import { hearsSomeone } from "./heard";

test("two people chat, call and verify, and a new device recovers the history", { tag: "@microphone" }, async ({ browser }) => {
  const [aName, bName] = [uniqueName("alice"), uniqueName("bob")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  const bobKey = await signUp(b, bName);
  await startChat(a, b, bName);

  await test.step("messages, edits, replies and reactions arrive", async () => {
    await send(a, "Hello **Bob**");
    await expect(message(b, "Hello Bob").locator("strong")).toHaveText("Bob");
    await message(b, "Hello Bob").locator(".bubble").dblclick();
    await send(b, "A reply");
    await expect(message(a, "A reply")).toBeVisible();
    await send(a, "[my bank](https://example.org/login)");
    await message(b, "my bank").locator("a").click();
    await expect(b.locator(".dialog")).toContainText("https://example.org/login");
    await b.locator(".dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(message(a, "A reply").locator(".quote")).toContainText("Hello Bob");
    // Two fingers on a trackpad start a reply too, but only when they travel far enough.
    await message(a, "A reply").locator(".bubble").hover();
    await a.mouse.wheel(30, 0);
    await a.waitForTimeout(250);
    await expect(a.locator(".composer-context")).toHaveCount(0);
    await a.mouse.wheel(60, 0);
    await expect(a.locator(".composer-context")).toContainText("A reply");
    await a.keyboard.press("Escape");
    // The keyboard can pick the message too: once up for the newest, again for the one above, down to go back.
    const context = a.locator(".composer-context");
    await expect(context).toHaveCount(0);
    const box = a.locator(".composer textarea");
    await box.press("Control+ArrowUp");
    await expect(context).toContainText("my bank");
    await box.press("Control+ArrowUp");
    await expect(context).toContainText("A reply");
    await box.press("Control+ArrowDown");
    await box.press("Control+ArrowDown");
    await expect(context).toHaveCount(0);
    // Typing with nothing focused goes into the message field.
    await box.blur();
    await a.keyboard.type("typed");
    await expect(box).toHaveValue("typed");
    await box.fill("");
    // Selecting part of a message quotes just that part.
    await message(a, "A reply").locator(".rich").evaluate((el) => {
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
      getSelection()!.setBaseAndExtent(text, 2, text, 7);
    });
    await message(a, "A reply").locator(".bubble").dispatchEvent("contextmenu", { button: 2, clientX: 400, clientY: 300 });
    await a.getByRole("menuitem", { name: "Quote" }).click();
    await expect(box).toHaveValue("> reply\n\n");
    await box.pressSequentially("only this part");
    await box.press("Enter");
    await expect(message(b, "only this part").locator("blockquote")).toHaveText("reply");
    await expect(a.locator(".message", { hasText: "Hello Bob" }).first().locator(".checks.read")).toBeVisible();
    await b.locator(".message.own", { hasText: "A reply" }).last().locator(".bubble").click({ button: "right" });
    await b.getByRole("menuitem", { name: "Edit" }).click();
    await send(b, "An edited reply");
    await expect(message(a, "An edited reply")).toContainText("edited");
    await openMenuOf(a, "An edited reply");
    await a.locator(".reaction-bar button").first().click();
    await expect(message(b, "An edited reply").locator(".reaction")).toBeVisible();
  });
  await test.step("messages are encrypted", async () => {
    await a.locator(".message", { hasText: "Hello Bob" }).first().locator(".bubble").click({ button: "right" });
    await a.getByRole("menuitem", { name: "Info" }).click();
    await expect(a.locator(".dialog")).toContainText("End-to-end encrypted");
    await a.keyboard.press("Escape");
    await expect(a.locator(".shield")).toHaveCount(0);
  });
  await test.step("a photo arrives", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC", "base64");
    await a.locator("input[type=file][accept*=image]").first().setInputFiles({ name: "dot.png", mimeType: "image/png", buffer: png });
    await a.locator(".dialog").getByRole("button", { name: "Send" }).click();
    await expect(b.locator(".media-tile img").first()).toBeVisible({ timeout: 20_000 });
  });
  await test.step("a voice call connects and is logged", async () => {
    await a.locator(".chat-header").getByRole("button", { name: /call/i }).first().click();
    await b.locator(".call-btn[data-accept]").first().click({ timeout: 20_000 });
    await expect(a.locator(".call-peer .call-timer, .call-peer p").first()).toHaveText(/\d:\d\d/, { timeout: 20_000 });
    await a.locator(".call-btn[data-danger]").click();
    await expect(b.locator(".call-screen")).toHaveCount(0);
    await expect(a.locator(".call-body").last()).toContainText("Outgoing call");
    await expect(b.locator(".call-body").last()).toContainText("Incoming call");
  });
  await test.step("a call can be declined, or cancelled before it is answered", async () => {
    const call = () => a.locator(".chat-header").getByRole("button", { name: /call/i }).first().click();
    await call();
    await expect(a.locator(".call-peer")).toContainText("Ringing");
    await b.getByRole("button", { name: "Decline", exact: true }).click({ timeout: 20_000 });
    await expect(a.locator(".toasts")).toContainText("declined");
    for (const p of [a, b]) await expect(p.locator(".call-screen")).toHaveCount(0);
    await expect(a.locator(".call-body").last()).toContainText("Declined call");
    await call();
    await expect(b.getByRole("button", { name: "Decline", exact: true })).toBeVisible({ timeout: 20_000 });
    await a.locator(".call-btn[data-danger]").click();
    await expect(b.locator(".call-screen")).toHaveCount(0);
    await expect(b.locator(".call-body").last()).toContainText("Missed call");
  });
  await test.step("without LiveKit the call goes from device to device", async () => {
    await a.route(/rtc\/transports/, (r) => r.fulfill({ status: 404, json: { errcode: "M_UNRECOGNIZED" } }));
    await a.locator(".chat-header").getByRole("button", { name: /call/i }).first().click();
    await b.locator(".call-btn[data-accept]").first().click({ timeout: 20_000 });
    await expect(a.locator(".call-screen:not(.group-call) .call-timer").first()).toHaveText(/\d:\d\d/, { timeout: 20_000 });
    await a.locator(".call-btn[data-danger]").click();
    await expect(b.locator(".call-screen")).toHaveCount(0);
  });
  await test.step("emoji verification", async () => {
    await a.locator(".chat-peer").click();
    await a.getByRole("button", { name: /Verify contact/ }).click();
    await b.getByRole("button", { name: "Accept" }).click({ timeout: 20_000 });
    await a.getByRole("button", { name: "Compare emoji" }).click({ timeout: 20_000 });
    await expect(a.locator(".sas")).toBeVisible({ timeout: 20_000 });
    await expect(b.locator(".sas")).toBeVisible();
    expect(await a.locator(".sas").innerText()).toBe(await b.locator(".sas").innerText());
    for (const p of [a, b]) await p.getByRole("button", { name: "They match" }).click();
    for (const p of [a, b]) {
      await expect(p.locator(".verify-done")).toBeVisible({ timeout: 20_000 });
      await p.getByRole("button", { name: "Done" }).click();
    }
  });
  await test.step("recovery on a second device", async () => {
    const b2 = await newPage(browser);
    await signIn(b2, bName);
    await b2.locator(".chat-row").first().click({ timeout: 30_000 });
    await expect(b2.locator(".undecryptable").first()).toBeVisible();
    await b2.getByText("Verify this device").first().click();
    await b2.getByRole("button", { name: "Use recovery key" }).click();
    await b2.locator(".dialog input").fill(bobKey);
    await b2.getByRole("button", { name: "Unlock history" }).click();
    await expect(message(b2, "Hello Bob")).toBeVisible({ timeout: 30_000 });
  });
});

test("the session survives a reload and works offline from the cache", async ({ browser }) => {
  const page = await newPage(browser);
  await signUp(page, uniqueName("solo"));
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "Saved Messages" }).click();
  await send(page, "Note to self");
  await expect(message(page, "Note to self").locator(".checks.read")).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(page.locator(".chat-row", { hasText: "Note to self" })).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(page.locator(".chat-row").first()).toBeVisible({ timeout: 20_000 });
  await page.context().setOffline(true);
  await page.reload();
  await page.locator(".chat-row", { hasText: "Saved Messages" }).click({ timeout: 20_000 });
  await expect(message(page, "Note to self")).toBeVisible();
});

test("a chat can be previewed unread, and several chats handled at once", async ({ browser }) => {
  const [aName, bName] = [uniqueName("ann"), uniqueName("ben")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  await b.locator(".tab-bar").getByText("Settings").click();
  await b.locator(".row", { hasText: "Saved Messages" }).click();
  // Making this chat takes a moment, and until then the one with Ann is still open.
  await expect(b.locator(".chat-header", { hasText: "Saved Messages" })).toBeVisible({ timeout: 15_000 });
  await send(b, "A note");
  await b.locator(".tab-bar").getByText("Chats", { exact: true }).click();
  await send(a, "Are you there?");
  const ann = b.locator(".chat-row", { hasText: aName });
  const notes = b.locator(".chat-row", { hasText: "Saved Messages" });
  await expect(ann.locator(".badge")).toHaveText("1");

  await ann.click({ button: "right" });
  await b.getByRole("menuitem", { name: "Preview" }).click();
  await expect(b.locator(".chat-peek .message", { hasText: "Are you there?" })).toBeVisible();
  // The chat behind a menu stands still, but the preview scrolls.
  await expect(b.locator(".chat-peek .timeline")).toHaveCSS("overflow-y", "auto");
  await expect(b.locator(".center-pane .timeline")).toHaveCSS("overflow-y", "hidden");
  await b.waitForTimeout(1500);
  await b.keyboard.press("Escape");
  await expect(b.locator(".chat-peek")).toHaveCount(0);
  await expect(ann.locator(".badge")).toHaveText("1");
  await expect(message(a, "Are you there?").locator(".checks.read")).toHaveCount(0);

  await ann.click({ modifiers: ["Meta"] });
  await notes.click();
  const bar = b.getByRole("toolbar", { name: "Selected chats" });
  await expect(bar).toContainText("2 selected");
  await bar.getByRole("button", { name: "Mark as read" }).click();
  await expect(message(a, "Are you there?").locator(".checks.read")).toBeVisible({ timeout: 15_000 });
  await expect(bar).toHaveCount(0);
  await ann.click({ modifiers: ["Meta"] });
  await notes.click();
  await bar.getByRole("button", { name: "Archive" }).click();
  await expect(b.locator(".archive-row")).toBeVisible({ timeout: 15_000 });
  await expect(ann.and(b.locator(":not(.archive-row)"))).toHaveCount(0);
  // Escape only leaves the selection. The open chat stays open.
  await b.locator(".archive-row").click();
  await notes.click({ modifiers: ["Meta"] });
  await b.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  await expect(b.locator(".composer")).toBeVisible();

  // A new message brings a chat back. A muted one stays where it is.
  await b.getByRole("button", { name: "Back to chats" }).click();
  await send(a, "One more thing");
  await expect(ann.and(b.locator(":not(.archive-row)"))).toContainText("One more thing", { timeout: 15_000 });
  await ann.click({ button: "right" });
  await b.getByRole("menuitem", { name: /^Mute/ }).click();
  await ann.click({ button: "right" });
  await b.getByRole("menuitem", { name: "Archive" }).click();
  await expect(b.locator(".archive-row")).toContainText(aName, { timeout: 15_000 });
  await send(a, "And another");
  await b.waitForTimeout(3000);
  await expect(b.locator(".archive-row")).toContainText(aName);
  await expect(ann.and(b.locator(":not(.archive-row)"))).toHaveCount(0);
});

test("a key file carries encrypted history to another device", async ({ browser }) => {
  const name = uniqueName("keys");
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, name);
  const openSettings = (page: Page) => page.locator(".tab-bar").getByText("Settings").click();
  await openSettings(a);
  await a.locator(".row", { hasText: "Saved Messages" }).click();
  await send(a, "Locked away");
  await expect(message(a, "Locked away").locator(".checks.read")).toBeVisible({ timeout: 20_000 });

  await openSettings(a);
  await a.locator(".row", { hasText: "Encryption" }).click();
  await a.locator(".row", { hasText: "Export message keys" }).click();
  await a.getByLabel("Passphrase", { exact: true }).fill("a long passphrase");
  await a.getByLabel("Repeat passphrase").fill("a long passphrase");
  const download = a.waitForEvent("download");
  await a.getByRole("button", { name: "Export", exact: true }).click();
  const file = await (await download).path();

  await signIn(b, name);
  const later = b.getByRole("button", { name: /Not now|Later|Skip/ });
  await b.locator(".chat-row").first().click({ timeout: 30_000 });
  if (await later.isVisible().catch(() => false)) await later.click();
  await expect(b.locator(".composer")).toBeVisible();
  await expect(message(b, "Locked away")).toHaveCount(0);
  await openSettings(b);
  await b.locator(".row", { hasText: "Encryption" }).click();
  await b.locator(".row", { hasText: "Import message keys" }).click();
  await b.getByLabel("Key file").setInputFiles(file);
  await b.getByLabel("Passphrase").fill("not the passphrase");
  await b.getByRole("button", { name: "Import", exact: true }).click();
  await expect(b.locator(".dialog").getByText(/passphrase/i).last()).toBeVisible();
  await b.getByLabel("Passphrase").fill("a long passphrase");
  await b.getByRole("button", { name: "Import", exact: true }).click();
  await expect(b.getByText(/\d+ keys? imported/)).toBeVisible({ timeout: 20_000 });
  await b.locator(".tab-bar").getByText("Chats", { exact: true }).click();
  await b.locator(".chat-row").first().click();
  await expect(message(b, "Locked away")).toBeVisible({ timeout: 20_000 });
});

test("the passcode lock hides chats, also after a restart", async ({ browser }) => {
  const page = await newPage(browser);
  await signUp(page, uniqueName("locked"));
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "Privacy and security" }).click();
  await page.locator(".row", { hasText: "Passcode lock" }).click();
  await page.getByRole("button", { name: "Set a passcode" }).click();
  await page.getByLabel("New passcode").fill("246813");
  await page.getByLabel("Repeat passcode").fill("246813");
  await expect(page.getByText("A passcode that deletes everything")).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".row", { hasText: "Change passcode" })).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await page.locator(".row", { hasText: "Lock now" }).click();
  await expect(page.getByText("Enter your passcode")).toBeVisible();
  await expect(page.locator(".app-root")).toBeHidden();
  await page.keyboard.type("246813"); // The field is ready, also without a click.
  await expect(page.locator(".app-root")).toBeVisible();
  // Whoever holds an open Kite can't change it.
  await page.locator(".row", { hasText: "Passcode lock" }).click();
  await expect(page.locator(".row", { hasText: "Change passcode" })).toHaveCount(0);
  await page.getByLabel("Passcode", { exact: true }).fill("246813");
  await page.locator(".row", { hasText: "Change passcode" }).click();
  await expect(page.getByLabel("New passcode")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+l");
  await expect(page.getByText("Enter your passcode")).toBeVisible();
  await expect(page.getByLabel("New passcode")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Enter your passcode")).toBeVisible();
  await page.getByLabel("Passcode", { exact: true }).fill("111111");
  await expect(page.getByText("Wrong passcode")).toBeVisible();
  await page.getByRole("button", { name: "Forgot passcode?" }).click();
  await page.locator(".dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".tab-bar")).toBeHidden();
  await page.getByLabel("Passcode", { exact: true }).fill("246813");
  await expect(page.locator(".tab-bar")).toBeVisible({ timeout: 20_000 });
});

test("a group has mentions, scheduled messages and encrypted calls", { tag: "@microphone" }, async ({ browser }) => {
  const [aName, bName] = [uniqueName("gina"), uniqueName("hugo")];
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await a.getByRole("button", { name: /New message/ }).first().click();
  await a.locator(".row", { hasText: "New group" }).click();
  await a.locator(".people-picker input").fill(`@${bName}:localhost`);
  await a.locator(".people-picker .row", { hasText: bName }).first().click();
  await a.getByRole("button", { name: "Next" }).click();
  await a.getByLabel("Group name").fill("Night shift");
  await a.getByRole("button", { name: "Create" }).click();
  await b.locator(".chat-row", { hasText: "Night shift" }).click({ timeout: 20_000 });
  await b.getByRole("button", { name: /^Join/ }).click();
  await expect(b.locator(".composer")).toBeVisible({ timeout: 15_000 });

  await test.step("a picked mention pings the person", async () => {
    const box = a.locator(".composer textarea");
    await box.pressSequentially(`Hi @${bName.slice(0, 6)}`);
    await a.locator(".suggestions [role=option]", { hasText: bName }).first().click();
    await box.pressSequentially("ready?");
    await box.press("Enter");
    await expect(message(b, "ready?")).toContainText(`Hi @${bName} ready?`, { timeout: 15_000 });
    await b.keyboard.press("Escape");
    await expect(b.locator(".composer")).toHaveCount(0);
    await box.pressSequentially(`@${bName.slice(0, 6)}`);
    await a.locator(".suggestions [role=option]", { hasText: bName }).first().click();
    await box.press("Enter");
    await expect(b.locator(".chat-row", { hasText: "Night shift" }).getByLabel("You were mentioned")).toBeVisible({ timeout: 15_000 });
    await b.locator(".chat-row", { hasText: "Night shift" }).click();
  });
  await test.step("a message can be scheduled, listed and sent early", async () => {
    const sent = a.waitForResponse((r) => r.request().method() !== "GET" && r.url().includes("msc4140") && r.ok());
    await a.locator(".composer textarea").fill("Later alligator");
    await a.locator(".send-btn").click({ button: "right" });
    await a.getByRole("menuitem", { name: "Schedule message" }).click();
    await a.getByRole("button", { name: "Schedule", exact: true }).click();
    const request = (await sent).request();
    expect(request.url() + request.postData()).toContain("m.room.encrypted");
    expect(request.postData()).not.toContain("alligator");
    await a.getByRole("button", { name: "Attach" }).click();
    await a.getByRole("menuitem", { name: "Scheduled messages" }).click();
    await expect(a.locator(".dialog")).toContainText("Later alligator");
    await expect(b.locator(".message", { hasText: "Later alligator" })).toHaveCount(0);
    await a.locator(".dialog").getByRole("button", { name: /send now/i }).click();
    await expect(message(b, "Later alligator")).toBeVisible({ timeout: 15_000 });
    await a.locator(".dialog").getByRole("button", { name: "Done" }).click();
  });
  await test.step("both sides see each other's video", async () => {
    await a.getByRole("button", { name: "Video call" }).click();
    await b.getByRole("button", { name: "Join", exact: true }).click({ timeout: 20_000 });
    await b.getByRole("button", { name: "Start video" }).click({ timeout: 20_000 });
    for (const p of [a, b]) {
      await expect(p.locator(".group-call header")).toContainText("2 participants");
      await expect(p.locator(".group-call header")).toContainText("encrypted");
      await expect.poll(() => p.locator(".group-call video").evaluateAll((v) => v.filter((x) => (x as HTMLVideoElement).videoWidth > 0 && (x as HTMLVideoElement).currentTime > 1).length), { timeout: 30_000 }).toBe(2);
      await hearsSomeone(p);
    }
    await b.getByRole("button", { name: "Leave" }).last().click();
    await b.getByRole("button", { name: "Join", exact: true }).click({ timeout: 20_000 });
    await b.getByRole("button", { name: "Mute", exact: true }).click();
    await expect(b.locator(".group-call header")).toContainText("2 participants", { timeout: 20_000 });
    await expect(b.getByRole("button", { name: "Unmute" })).toBeVisible();
    await expect(a.locator(".call-tile", { hasText: bName }).locator(".call-tile-name svg")).toBeVisible();
    for (const p of [b, a]) await p.getByRole("button", { name: "Leave" }).last().click();
    await expect(a.getByRole("button", { name: "Join", exact: true })).toHaveCount(0);
  });
});

test("by touch: hold to record, and tap twice to react", async ({ browser }) => {
  const [aName, bName] = [uniqueName("lena"), uniqueName("milo")];
  const phone = { viewport: { width: 402, height: 874 }, isMobile: true, hasTouch: true, permissions: ["microphone", "camera"] };
  const [a, b] = [await newPage(browser, phone), await newPage(browser)];
  await signUp(a, aName);
  await signUp(b, bName);
  await startChat(a, b, bName);
  const mic = a.locator(".mic-btn");
  const voices = a.locator(".message .waveform");

  await hold(mic, 1500);
  await expect(voices).toHaveCount(1, { timeout: 15_000 });
  await expect(b.locator(".message .waveform")).toHaveCount(1, { timeout: 15_000 });
  await hold(mic, 1200, { left: 170 });
  await expect(a.locator(".recorder")).toHaveCount(0);
  await hold(mic, 1200, { up: 130 });
  await expect(a.locator(".recorder")).toBeVisible();
  await expect(a.getByText("Slide to cancel")).toHaveCount(0);
  await a.getByRole("button", { name: "Discard recording" }).click();
  await hold(mic, 60);
  await expect(mic).toHaveAccessibleName("Record video message");
  await hold(mic, 1800);
  for (const page of [a, b]) {
    const round = page.locator(".message .round-video");
    await expect(round).toHaveCount(1, { timeout: 20_000 });
    const video = round.locator("video");
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth > 0 && !v.paused && v.currentTime > 0), { timeout: 15_000 }).toBe(true);
    // It plays where people can see it. Once the blurred picture lay on top of it.
    await round.scrollIntoViewIfNeeded();
    expect(await round.evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return document.elementsFromPoint(left + width / 2, top + height / 3)[0]!.tagName;
    })).toBe("VIDEO");
    // A tap plays it once with sound. Then it goes on without.
    await round.click();
    await expect(round.locator(".round-progress")).toBeVisible();
    await expect(round.locator(".round-progress")).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.muted && !v.paused)).toBe(true);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/round-${page === a ? "own" : "other"}.png` });
  }
  await hold(mic, 60);
  await expect(mic).toHaveAccessibleName("Record voice message");
  await expect(voices).toHaveCount(1);

  // Letting go of a long press only leaves the menu open. Sliding onto an item and letting go picks it.
  await send(b, "Hold me");
  const held = message(a, "Hold me").locator(".bubble");
  await hold(held, 600);
  const copy = a.getByRole("menuitem", { name: "Copy text", exact: true });
  await expect(copy).toBeVisible();
  await copy.dispatchEvent("click", { detail: 1 }); // What iOS may send for the finger that opened the menu.
  await a.waitForTimeout(200);
  await expect(copy).toBeVisible();
  await copy.click();
  await expect(a.locator(".menu")).toHaveCount(0);
  await a.waitForTimeout(300);
  await held.evaluate(async (el) => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const middle = (e: Element) => (({ left, top, width, height }) => ({ clientX: left + width / 2, clientY: top + height / 2 }))(e.getBoundingClientRect());
    const fire = (type: string, at: object) => el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [at], changedTouches: [at] }));
    fire("touchstart", middle(el));
    await wait(600);
    const reply = middle([...document.querySelectorAll("[role=menuitem]")].find((x) => x.textContent === "Reply")!);
    fire("touchmove", reply);
    await wait(50);
    fire("touchend", reply);
  });
  await expect(a.locator(".menu")).toHaveCount(0);
  await expect(a.locator(".composer-context")).toContainText("Hold me");
  await a.getByRole("button", { name: "Cancel reply" }).click();

  await send(b, "Tap me");
  const bubble = message(a, "Tap me").locator(".bubble");
  await bubble.tap();
  await a.waitForTimeout(500);
  await expect(message(a, "Tap me").locator(".reaction")).toHaveCount(0);
  await bubble.dblclick();
  await expect(message(b, "Tap me").locator(".reaction")).toHaveCount(1, { timeout: 15_000 });
  await a.waitForTimeout(500);
  await bubble.dblclick();
  await expect(message(b, "Tap me").locator(".reaction")).toHaveCount(0, { timeout: 15_000 });
});
