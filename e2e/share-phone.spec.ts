import { expect, test, type Page } from "@playwright/test";
import { groupWithBot, join } from "./bot";
import { message, newPage, signUp, uniqueName } from "./helpers";
import { asIphone } from "./ios";

/** Someone picks Kite in another app's share sheet, which opens Kite. */
const share = (a: Page, what: { photos?: number; files?: number; text?: string }) =>
  a.evaluate(({ photos = 0, files = 0, text }) => {
    const picture = (n: number) => {
      const c = Object.assign(document.createElement("canvas"), { width: 400, height: 300 });
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = `hsl(${n * 80} 55% 60%)`;
      ctx.fillRect(0, 0, 400, 300);
      return { path: c.toDataURL("image/jpeg"), name: `IMG_${n}.jpg`, type: "image/jpeg" };
    };
    const w = window as unknown as { phone: { shared: object }; tell(event: string, data: unknown): void };
    w.phone.shared = { files: [...Array.from({ length: photos }, (_, n) => picture(n)), ...Array.from({ length: files }, (_, n) => ({ path: "data:application/pdf;base64,JVBERg==", name: `plan${n}.pdf`, type: "application/pdf" }))], text };
    w.tell("appUrlOpen", { url: "example.kite.matrix:/share" });
  }, what);

test("photos, files and links from other apps go to the chats that were picked", async ({ browser }) => {
  const a = await newPage(browser);
  const name = uniqueName("nina");
  await asIphone(a);
  await signUp(a, name);
  const [harbour, garden] = [await groupWithBot(`@${name}:localhost`, "Harbour"), await groupWithBot(`@${name}:localhost`, "Garden")];
  await join(a, "Harbour");
  await a.goBack();
  await join(a, "Garden");
  await a.goBack();

  await share(a, { photos: 3 });
  const sheet = a.locator(".sheet", { hasText: "Send 3 photos" });
  await expect(sheet.locator(".share-strip img")).toHaveCount(3);
  await expect(sheet.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await sheet.locator(".row", { hasText: "Harbour" }).click();
  await sheet.getByLabel("Add a caption").fill("From the lake");
  await a.waitForTimeout(400);
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/share-photos.png` });
  await sheet.getByRole("button", { name: "Send", exact: true }).click();
  // The chat opens, so one sees them go.
  await expect(message(a, "From the lake").locator(".album .media-tile")).toHaveCount(3, { timeout: 20_000 });
  await expect(a.locator(".sheet")).toHaveCount(0);
  await expect.poll(async () => (await harbour.messages())[0]?.content.itemtypes?.length, { timeout: 15_000 }).toBe(3);

  // A link, to several chats. Another one came first and was closed.
  await share(a, { text: "https://example.org/old" });
  await a.locator(".sheet").getByRole("button", { name: /Close|Cancel/ }).click();
  await share(a, { text: "https://example.org/boats" });
  const words = a.locator(".sheet", { hasText: "Send to" });
  await expect(words.getByLabel("Message")).toHaveValue("https://example.org/boats");
  for (const chat of ["Harbour", "Garden"]) await words.locator(".row", { hasText: chat }).click();
  await words.getByRole("button", { name: "Send", exact: true }).click();
  await expect(a.getByText("Sent to 2 chats")).toBeVisible();
  for (const bot of [harbour, garden]) await expect.poll(async () => (await bot.messages())[0]?.content.body, { timeout: 15_000 }).toBe("https://example.org/boats");

  await share(a, { files: 2 });
  await expect(a.locator(".sheet .share-file")).toHaveText(["plan0.pdf", "plan1.pdf"]);
  await a.locator(".sheet .row", { hasText: "Garden" }).click();
  await a.locator(".sheet").getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(async () => (await garden.messages()).slice(0, 2).map((m) => m.content.filename).sort(), { timeout: 15_000 }).toEqual(["plan0.pdf", "plan1.pdf"]);

  // Nothing is left for the next time.
  await a.evaluate(() => (window as unknown as { tell(event: string, data: unknown): void }).tell("appUrlOpen", { url: "example.kite.matrix:/share" }));
  await a.waitForTimeout(500);
  await expect(a.locator(".sheet")).toHaveCount(0);
});
