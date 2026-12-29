import { expect, test, type Page } from "@playwright/test";
import { message, newPage, send, signUp, startChat, uniqueName } from "./helpers";

/** Stands in for the Mac app around the page. Keeps what it was asked to show, and can click on it. */
async function asMac(page: Page) {
  await page.addInitScript(() => {
    const shown: { title: string; body: string; room: string; about: string; answer: string }[] = [];
    const answers: { id: string }[] = [];
    const cleared: string[] = [];
    const callbacks = new Map<number, (e: unknown) => void>();
    const listeners: { event: string; handler: number }[] = [];
    // A click that starts the app comes before the page.
    let clicked: string | null = sessionStorage.getItem("t:clicked");
    sessionStorage.removeItem("t:clicked");
    let n = 0;
    const answer = (cmd: string, args: any): unknown => {
      if (cmd === "languages") return ["en"];
      if (cmd === "secure_get") return localStorage.getItem(`t:${args.key}`);
      if (cmd === "secure_set") return void localStorage.setItem(`t:${args.key}`, args.value);
      if (cmd === "secure_remove") return void localStorage.removeItem(`t:${args.key}`);
      if (cmd === "plugin:event|listen") return (listeners.push(args), ++n);
      if (cmd === "notify_permission") return "granted";
      if (cmd === "notify_show") return void shown.push(args);
      if (cmd === "notify_clear") return void cleared.push(...args.rooms);
      if (cmd === "notify_clicked") return [clicked, (clicked = null)][0];
      if (cmd === "notify_answers") return answers.map((a) => JSON.stringify(a));
      if (cmd === "notify_answered") return void answers.splice(answers.findIndex((a) => a.id === args.id), 1);
      return null;
    };
    const say = (event: string) => listeners.forEach((l) => l.event === event && callbacks.get(l.handler)?.({ event, id: 1, payload: null }));
    const click = (about: string) => {
      clicked = about;
      say("notified");
    };
    /** Done on the notification itself. */
    const act = (kind: string, text: string, about: string) => {
      answers.push({ id: `a${answers.length}`, kind, text, at: Date.now(), about } as { id: string });
      say("answered");
    };
    const look = { away: false };
    document.hasFocus = () => !look.away;
    Object.assign(window, {
      mac: { shown, cleared, click, look, act, answers },
      __TAURI_INTERNALS__: { invoke: async (cmd: string, args: unknown) => answer(cmd, args), transformCallback: (cb: (e: unknown) => void) => (callbacks.set(++n, cb), n), unregisterCallback: () => undefined, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } }, convertFileSrc: (p: string) => p },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined },
    });
  });
}

test("on a Mac, a click on a notification opens the thread its message is in", async ({ browser }) => {
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await asMac(a);
  const name = uniqueName("remy");
  await signUp(a, uniqueName("rosa"));
  await signUp(b, name);
  await startChat(a, b, name);
  await send(a, "Which boat?");
  await message(b, "Which boat?").click({ button: "right" });
  const shown = () => a.evaluate(() => (window as any).mac.shown as { body: string; room: string; about: string }[]);
  const away = (v: boolean) => a.evaluate((v) => void ((window as any).mac.look.away = v), v);
  await away(true);
  await b.getByRole("menuitem", { name: "Reply in thread" }).click();
  await send(b, "The blue one");
  await expect.poll(async () => (await shown()).map((s) => s.body), { timeout: 15_000 }).toEqual(["The blue one"]);
  const [first] = await shown();
  const about = JSON.parse(first!.about) as { roomId: string; threadId: string };
  expect(about).toEqual({ roomId: first!.room, eventId: expect.stringMatching(/^\$/) as unknown, threadId: expect.stringMatching(/^\$/) as unknown });

  const pane = a.locator(".info-pane");
  await expect(pane).toHaveCount(0);
  await away(false);
  await a.evaluate((s) => (window as any).mac.click(s), first!.about);
  await expect(message(pane as unknown as Page, "The blue one")).toBeVisible({ timeout: 15_000 });
  await expect(pane.locator(".composer textarea")).toHaveAttribute("placeholder", "Reply");
  // Once it's read there's nothing left to tell about.
  await expect.poll(() => a.evaluate(() => (window as any).mac.cleared as string[]), { timeout: 15_000 }).toContain(first!.room);

  // The click that starts Kite.
  await pane.getByRole("button", { name: "Back" }).click();
  await expect(pane).toHaveCount(0);
  await a.evaluate((s) => sessionStorage.setItem("t:clicked", s), first!.about);
  await a.reload();
  await expect(pane.locator(".composer textarea")).toHaveAttribute("placeholder", "Reply", { timeout: 20_000 });
});

test("a swipe to reply is over when the fingers have gone far enough, not when the trackpad has stopped rolling", async ({ browser }) => {
  const a = await newPage(browser);
  await signUp(a, uniqueName("lev"));
  await a.locator(".tab-bar").getByText("Settings").click();
  await a.locator(".row", { hasText: "Saved Messages" }).click();
  await send(a, "Far away");
  await send(a, "Not so far");
  for (const text of ["Far away", "Not so far"]) await expect(message(a, text).locator(".checks:not(.sending)")).toBeVisible({ timeout: 15_000 });
  /** Rolls out as a trackpad does, and tells how long the message was aside. */
  const swipe = (text: string, deltas: number[]) => message(a, text).locator(".bubble").evaluate(async (el, deltas) => {
    const moved = () => { for (let e: HTMLElement | null = el as HTMLElement; e && !e.classList.contains("message-slot"); e = e.parentElement) if (e.style.transform.includes("translate3d")) return true; return false; };
    const start = performance.now();
    let last = 0;
    let far = false;
    for (const deltaX of deltas) {
      el.dispatchEvent(new WheelEvent("wheel", { deltaX, deltaY: 0, bubbles: true, cancelable: true }));
      await new Promise(requestAnimationFrame);
      if (moved()) (far = true, last = performance.now() - start);
    }
    return { far, last, all: performance.now() - start, still: moved() };
  }, deltas);
  const rolling = (from: number) => Array.from({ length: 75 }, (_, i) => from * 0.95 ** i);
  const reply = a.locator(".composer-context");
  const long = await swipe("Far away", [6, 14, 24, 30, ...rolling(28)]);
  expect(long).toMatchObject({ far: true, still: false });
  expect(long.last).toBeLessThan(Math.min(600, long.all * 0.6));
  await expect(reply).toContainText("Far away");
  await a.keyboard.press("Escape");
  await expect(reply).toHaveCount(0);
  // A short one goes back and starts nothing.
  await a.waitForTimeout(200);
  const short = await swipe("Not so far", [4, 9, 6, 3, 1.5, ...Array.from({ length: 60 }, () => 0.4)]);
  expect(short).toMatchObject({ far: true, still: false });
  expect(short.last).toBeLessThan(600);
  await expect(reply).toHaveCount(0);
});

test("on a Mac, a notification can be answered without opening Kite", async ({ browser }) => {
  const [a, b] = [await newPage(browser), await newPage(browser)];
  await asMac(a);
  const name = uniqueName("remy");
  await signUp(a, uniqueName("rosa"));
  await signUp(b, name);
  await startChat(a, b, name);
  await a.keyboard.press("Escape");
  await a.evaluate(() => void ((window as any).mac.look.away = true));
  await send(b, "Coffee?");
  const shown = () => a.evaluate(() => (window as any).mac.shown as { body: string; about: string; answer: string }[]);
  await expect.poll(async () => (await shown()).map((s) => [s.body, s.answer]), { timeout: 15_000 }).toEqual([["Coffee?", "reply"]]);
  const [first] = await shown();
  await a.evaluate((about) => (window as any).mac.act("reply", "On my way", about), first!.about);
  await expect(message(b, "On my way")).toBeVisible({ timeout: 15_000 });
  await expect(message(b, "Coffee?").locator(".checks")).toHaveAttribute("aria-label", /read/i, { timeout: 15_000 });
  await expect.poll(() => a.evaluate(() => (window as any).mac.answers.length as number)).toBe(0);
  expect(await b.locator(".message", { hasText: "On my way" }).count()).toBe(1);
});
