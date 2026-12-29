import { devices, expect, test, type Page } from "@playwright/test";
import { hold, message, newPage, signUp, uniqueName } from "./helpers";

/** Stands in for the native side: a download that takes a moment, and a model with fixed answers. */
async function withModel(page: Page, status: "absent" | "ready") {
  await page.addInitScript((first) => {
    const model = { status: first as string, progress: 0, bytes: 2841481184, error: null as string | null };
    const asked: { prompts: string[]; grammar: string }[] = [];
    Object.assign(window, { asked, model });
    const answer = (cmd: string, args: any): unknown => {
      if (cmd === "notify_answers") return [];
      if (cmd === "languages") return ["uk-UA", "en-US"];
      if (cmd === "secure_get") return localStorage.getItem(`t:${args.key}`);
      if (cmd === "secure_set") return void localStorage.setItem(`t:${args.key}`, args.value);
      if (cmd === "secure_remove") return void localStorage.removeItem(`t:${args.key}`);
      if (cmd === "model_state") {
        if (model.status === "downloading" && (model.progress += 0.25) >= 1) Object.assign(model, { status: "ready", progress: 1 });
        return { ...model };
      }
      if (cmd === "model_download") return void Object.assign(model, { status: "downloading", progress: 0 });
      if (cmd === "model_cancel" || cmd === "model_remove") return void Object.assign(model, { status: "absent" });
      if (cmd === "model_run") {
        asked.push(args);
        return new Promise((r) => setTimeout(() => r(["Купує квитки до\nКвитки до Львова\nПоїздка до Львова."]), 300));
      }
      return cmd.includes("is_permission_granted") ? false : null;
    };
    let n = 0;
    // The Mac's web view has this, a phone's hasn't.
    if (!("Notification" in window)) Object.assign(window, { Notification: { permission: "denied" } });
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (cmd: string, args: unknown) => answer(cmd, args), transformCallback: () => ++n, unregisterCallback: () => undefined, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } }, convertFileSrc: (p: string) => p }, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined } });
  }, status);
}
const shot = async (p: Page, n: string) => process.env.SHOTS && (await p.evaluate(() => (document.documentElement.dataset.platform = "ios")), await p.waitForTimeout(500), await p.screenshot({ path: `${process.env.SHOTS}/${n}.png` }));
const tap = async (p: Page, text: string) => (await p.locator(".composer textarea").last().fill(text), await p.getByRole("button", { name: "Send", exact: true }).last().click());
async function threadOf(p: Page, text: string) {
  await p.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Settings/ }).click();
  await p.locator(".row", { hasText: "Saved Messages" }).click();
  await tap(p, text);
  await expect(message(p, text).locator(".checks:not(.sending)")).toBeVisible({ timeout: 15_000 });
  await hold(message(p, text).locator(".bubble"), 600);
  await p.getByRole("menuitem", { name: "Reply in thread" }).click();
  await tap(p, "Можу ввечері");
  await p.getByRole("button", { name: "Thread options" }).click();
  await p.getByRole("menuitem", { name: "Name thread" }).click();
}

test("the first suggestion brings the model, and a tap on a name fills it in", async ({ browser }) => {
  const p = await newPage(browser, devices["iPhone 15"]);
  await withModel(p, "absent");
  await signUp(p, uniqueName("lev"));
  await threadOf(p, "Хто купує квитки на потяг до Львова?");
  const dialog = p.getByRole("dialog");
  await dialog.getByRole("button", { name: "Suggest a name" }).click();
  // Nothing is downloaded before the person has read what and from where.
  await expect(dialog).toContainText("Hugging Face");
  expect(await p.evaluate(() => (window as any).model.status)).toBe("absent");
  await shot(p, "s1");
  await dialog.getByRole("button", { name: /^Download/ }).click();
  await expect(dialog.getByRole("progressbar")).toBeVisible();
  await shot(p, "s2");
  const names = dialog.getByRole("group", { name: "Suggested names" }).getByRole("button");
  // The one that breaks off in the middle isn't offered.
  await expect(names).toHaveText(["Квитки до Львова", "Поїздка до Львова"]);
  await names.first().click();
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Квитки до Львова");
  await expect(names.first()).toHaveAttribute("aria-pressed", "true");
  await shot(p, "s3");
  const asked = await p.evaluate(() => (window as any).asked as { prompts: string[] }[]);
  expect(asked).toHaveLength(1);
  expect(asked[0]!.prompts[0]).toContain("— Хто купує квитки на потяг до Львова?\n— Можу ввечері");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(p.locator(".chat-peer").last()).toContainText("Квитки до Львова");
});

test("without a model there is only the field, as in a browser", async ({ browser }) => {
  const p = await newPage(browser, devices["iPhone 15"]);
  await signUp(p, uniqueName("ira"));
  await threadOf(p, "Хто поллє квіти?");
  await expect(p.getByRole("dialog").getByLabel("Name")).toBeVisible();
  await expect(p.getByRole("dialog").getByRole("button", { name: /Suggest/ })).toHaveCount(0);
});

test("a thread that starts with a link is named after the page, if the server may look", async ({ browser }) => {
  const p = await newPage(browser, { ...devices["iPhone 15"], serviceWorkers: "block" });
  await withModel(p, "ready");
  const looked: string[] = [];
  await p.route(/preview_url/, (route) => (looked.push(new URL(route.request().url()).searchParams.get("url")!), route.fulfill({ json: { "og:title": "Полиця з дуба без верстата" } })));
  await signUp(p, uniqueName("olha"));
  const dialog = p.getByRole("dialog");
  const prompt = () => p.evaluate(() => (window as any).asked.at(-1)?.prompts[0] as string | undefined);
  await threadOf(p, "Глянь https://example.org/shelf");
  // Saved messages are encrypted. The server doesn't hear about links from there unless the person has allowed it.
  await dialog.getByRole("button", { name: "Suggest a name" }).click();
  await expect.poll(prompt).toContain("— Глянь\n— Можу ввечері");
  expect(looked).toEqual([]);
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await p.goBack();
  await p.goBack();
  await p.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Settings/ }).click();
  await p.locator(".row", { hasText: "Privacy" }).first().click();
  await p.getByRole("switch", { name: "In encrypted chats too" }).click();
  await p.goBack();
  await threadOf(p, "https://example.org/shelf?again");
  await dialog.getByRole("button", { name: "Suggest a name" }).click();
  await expect.poll(prompt).toContain("— Полиця з дуба без верстата\n— Можу ввечері");
  expect(looked).toContain("https://example.org/shelf?again");
});
