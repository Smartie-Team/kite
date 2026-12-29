import { expect, test, type Page } from "@playwright/test";
import { groupWithBot, join } from "./bot";
import { message, newPage, openMenuOf, signUp, uniqueName } from "./helpers";

const picture = (a: Page, colour: string) =>
  a.evaluate((colour) => {
    const c = Object.assign(document.createElement("canvas"), { width: 300, height: 200 });
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = colour;
    ctx.fillRect(0, 0, 300, 200);
    return c.toDataURL("image/png").split(",")[1]!;
  }, colour).then((s) => Buffer.from(s, "base64"));

test("albums go both ways between Kite and Element X, as one message", async ({ browser }) => {
  const a = await newPage(browser);
  const name = uniqueName("rosa");
  await signUp(a, name);
  const me = `@${name}:localhost`;
  const bot = await groupWithBot(me, "Harbour");
  await join(a, "Harbour");
  const colours = await Promise.all(["#c33", "#3c3", "#33c"].map((c) => picture(a, c)));

  // The way Element X sends them.
  const itemtypes = await Promise.all(colours.map(async (data, i) => ({ itemtype: "m.image", body: `${i}.png`, url: await bot.upload(data, "image/png"), info: { w: 300, h: 200, mimetype: "image/png", size: data.length } })));
  await bot.post({ msgtype: "dm.filament.gallery", body: "Three boats", itemtypes });
  const theirs = message(a, "Three boats");
  await expect(theirs.locator(".album .media-tile img")).toHaveCount(3, { timeout: 15_000 });
  await theirs.locator(".media-tile").nth(1).click();
  await expect(a.locator(".viewer-count")).toHaveText("2 of 3");
  await expect(a.locator(".viewer footer")).toHaveText("Three boats");
  await a.keyboard.press("ArrowRight");
  await expect(a.locator(".viewer-count")).toHaveText("3 of 3");
  await a.keyboard.press("Escape");
  await expect(a.locator(".viewer")).toHaveCount(0);

  // And the way Kite does.
  const input = a.locator("input[type=file][accept*=image]").first();
  await input.setInputFiles(colours.slice(0, 2).map((buffer, i) => ({ name: `${i}.png`, mimeType: "image/png", buffer })));
  await a.locator(".caption-bar .send-btn").click();
  await expect(a.locator(".message.own .album .media-tile img")).toHaveCount(2, { timeout: 15_000 });
  await expect(a.locator(".upload-row")).toHaveCount(0);
  await expect.poll(async () => (await bot.messages())[0]!.content, { timeout: 15_000 }).toMatchObject({
    msgtype: "dm.filament.gallery", body: "", "m.mentions": {},
    itemtypes: [0, 1].map((i) => ({ itemtype: "m.image", body: `${i}.png`, filename: `${i}.png`, url: expect.stringMatching(/^mxc:/) as unknown, info: { w: 300, h: 200, mimetype: "image/png" } })),
  });

  // A caption can come later, and the photos stay.
  const own = a.locator(".message.own", { has: a.locator(".album") });
  await expect(own.locator(".checks.sending")).toHaveCount(0, { timeout: 15_000 });
  await own.click({ button: "right" });
  await a.getByRole("menuitem", { name: "Edit" }).click();
  await a.locator(".composer textarea").last().fill("Two of them");
  await a.keyboard.press("Enter");
  await expect(own).toContainText("Two of them", { timeout: 15_000 });
  await expect(own.locator(".media-tile")).toHaveCount(2);
  await expect.poll(async () => (await bot.messages())[0]!.content["m.new_content"], { timeout: 15_000 }).toMatchObject({ msgtype: "dm.filament.gallery", body: "Two of them", itemtypes: [{ itemtype: "m.image" }, { itemtype: "m.image" }] });

  // Shared media has every photo on its own, the newest first.
  await a.locator(".chat-header button").nth(0).click();
  await expect(a.locator(".media-grid button")).toHaveCount(5, { timeout: 15_000 });

  // All of them go along when they're forwarded.
  await openMenuOf(a, "Three boats");
  await a.getByRole("menuitem", { name: "Forward" }).click();
  await a.locator(".sheet .row, .dialog .row", { hasText: "Harbour" }).last().click();
  await a.getByRole("button", { name: "Send", exact: true }).last().click();
  await expect.poll(async () => (await bot.messages())[0]!.content, { timeout: 15_000 }).toMatchObject({ body: "Three boats", itemtypes: [{}, {}, {}], "app.kite.forwarded_from": { user_id: bot.user } });
});

test("a photo that fails keeps the others waiting, and can be tried again or left out", async ({ browser }) => {
  const a = await newPage(browser);
  const name = uniqueName("rosa");
  await signUp(a, name);
  const bot = await groupWithBot(`@${name}:localhost`, "Harbour");
  await join(a, "Harbour");
  const colours = await Promise.all(["#c33", "#3c3", "#33c"].map((c) => picture(a, c)));
  // Playwright's WebKit doesn't let tests step in between uploads, so the page itself sends the second one astray.
  await a.evaluate(() => {
    const w = window as unknown as { uploads: number; broken: boolean };
    const open = XMLHttpRequest.prototype.open as (...args: unknown[]) => void;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      const astray = method === "POST" && String(url).includes("/upload") && ++w.uploads === 2 && w.broken;
      open.call(this, method, astray ? String(url).replace("/upload", "/nowhere") : url, ...(rest.length ? rest : [true]));
    } as typeof XMLHttpRequest.prototype.open;
  });
  const upload = (broken: boolean) => a.evaluate((broken) => void Object.assign(window, { uploads: 0, broken }), broken);
  await upload(true);
  const pick = async () => {
    await a.locator("input[type=file][accept*=image]").first().setInputFiles(colours.map((buffer, i) => ({ name: `${i}.png`, mimeType: "image/png", buffer })));
    await a.getByLabel("Caption").fill("Boats");
    await a.locator(".caption-bar .send-btn").click();
    await expect(a.locator(".upload-row .retry")).toContainText("Tap to retry", { timeout: 15_000 });
    await expect(a.locator(".upload-row .media-tile")).toHaveCount(3);
    expect((await bot.messages()).filter((m) => m.content.itemtypes?.length === 3 && !sent.has(m.event_id as string))).toHaveLength(0);
  };
  const sent = new Set<string>();
  const files = async () => {
    const [last] = await bot.messages();
    return last && !sent.has(last.event_id as string) ? (last.content.itemtypes as { body: string }[] | undefined)?.map((i) => i.body) : undefined;
  };
  await pick();
  await a.locator(".upload-row .retry").click();
  await expect.poll(files, { timeout: 15_000 }).toEqual(["0.png", "1.png", "2.png"]);
  // The first one wasn't uploaded again.
  expect(await a.evaluate(() => (window as unknown as { uploads: number }).uploads)).toBe(4);
  sent.add((await bot.messages())[0]!.event_id as string);

  await upload(true);
  await pick();
  await a.locator(".upload-row .media-tile").nth(1).getByRole("button", { name: "Cancel upload" }).click();
  await expect.poll(files, { timeout: 15_000 }).toEqual(["0.png", "2.png"]);
  await expect(a.locator(".upload-row")).toHaveCount(0);
});

test("mentions look the same whoever sent them and with whatever app", async ({ browser }) => {
  const a = await newPage(browser);
  const name = uniqueName("rosa");
  await signUp(a, name);
  const me = `@${name}:localhost`;
  const bot = await groupWithBot(me, "Harbour");
  await join(a, "Harbour");
  const at = { "m.mentions": { user_ids: [me] } };
  const html = (link: string, body: string) => ({ msgtype: "m.text", body, format: "org.matrix.custom.html", formatted_body: `${link} one`, ...at });
  await bot.post(html(`<a href="https://matrix.to/#/${me}">${name}</a>`, `${name} one`));
  await bot.post(html(`<a href="https://matrix.to/#/${encodeURIComponent(me)}">@${name}</a>`, `@${name} one`));
  await bot.post({ msgtype: "m.text", body: `@${name} one`, ...at });
  await bot.post({ msgtype: "m.text", body: `${me} one`, ...at });
  const all = a.locator(".message .mention");
  await expect(all).toHaveText(Array(4).fill(`@${name}`), { timeout: 15_000 });

  // One from here.
  const box = a.locator(".composer textarea").last();
  await box.pressSequentially("@bot");
  await a.locator(".suggestions [role=option]", { hasText: "bot" }).first().click();
  await box.press("End");
  await box.pressSequentially("two");
  await box.press("Enter");
  // Not the copy that flies there from the text field.
  const own = a.locator(".message.own[data-id] .mention");
  await expect(own).toHaveText(`@${bot.user.slice(1).split(":")[0]}`, { timeout: 15_000 });
  const look = (el: Element) => [getComputedStyle(el).fontWeight, getComputedStyle(el).textDecorationLine];
  expect(await own.evaluate(look)).toEqual(await all.first().evaluate(look));
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/mentions.png` });
});
