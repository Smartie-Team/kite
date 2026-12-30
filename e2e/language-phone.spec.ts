import { expect, test, type Page } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { asIphone } from "./ios";
import { goBack, TOPMOST } from "./topmost";
import { call, chatWith } from "./reminders";

/** Names, addresses and what has no Ukrainian word. */
const FINE = /\b(Kite|Matrix|iPhone|iPad|Mac|Apple|Face ID|Touch ID|QR|GIF|PNG|Enter|Shift|Wi-Fi|Google|Gemma|Hugging Face|Telegram( for iOS)?|Element( X)?|OpenFreeMap|GNU|General Public License|GPL|MIT|Apache|IP|ID|iCloud|localhost|English|px|SF|iOS|Capacitor|Tauri|React|tinyasr|llama\.cpp|Silero( VAD)?|Boathouse|server|name|org|user|[A-Z]{10}|[A-Z]{1,2}|ffff)\b/g;
/** Everything on the screen that's still in English, or that doesn't fit. */
const wrong = (page: Page, mine: string[]) => page.evaluate(({ fine, mine, topmost }) => {
  const isTopmost = new Function(`return ${topmost}`)() as (el: Element) => boolean;
  const found = new Set<string>();
  const look = (el: Element, text: string | null, what: string) => {
    let rest = text ?? "";
    for (const m of mine) rest = rest.replaceAll(m, "");
    rest = rest.replace(new RegExp(fine, "g"), "").replace(/[@#!$][\w.:=-]+/g, "").replace(/https?:\S+/g, "");
    if (/[A-Za-z]{2,}/.test(rest)) found.add(`${what} ${text!.trim().slice(0, 80)}`);
  };
  const seen = (el: Element) => {
    return isTopmost(el) && !el.closest(".source, .recovery-key, .emoji, .message, svg, style, script");
  };
  for (const el of document.querySelectorAll<HTMLElement>("body *")) {
    if (!seen(el)) continue;
    for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent!.trim()) look(el, n.textContent, "text:");
    for (const a of ["aria-label", "placeholder", "title", "alt"]) if (el.hasAttribute(a) && !el.closest(".avatar, .emoji-grid")) look(el, el.getAttribute(a), `${a}:`);
    // A button whose words don't fit into it.
    if (el.matches(".btn, .segmented button, .tab-bar button, .list-header h1, .page-title") && el.scrollWidth > el.clientWidth + 1) found.add(`cut off: ${el.textContent!.trim().slice(0, 60)}`);
  }
  if (document.documentElement.scrollWidth > innerWidth) found.add("the page scrolls sideways");
  return [...found];
}, { fine: FINE.source, mine, topmost: TOPMOST.toString() });

test("in Ukrainian nothing is left in English, and everything fits", async ({ browser }) => {
  test.setTimeout(180_000);
  const me = uniqueName("oksana");
  const a = await newPage(browser);
  await asIphone(a);
  await signUp(a, me);
  const chat = await chatWith(a, me, "Boathouse", ["Oil the hinges", "And the lock"]);
  await chat.say("Yes", { "m.relates_to": { rel_type: "m.thread", event_id: chat.ids[0] } });
  await chat.setReminders({ [chat.ids[0]!]: { room: chat.roomId, at: Date.now() - 1000 }, [chat.ids[1]!]: { room: chat.roomId, at: Date.now() + 1e8 } });
  const mine = [me, "Boathouse", "Oil the hinges", "And the lock", "Yes"];
  const { displayname } = await call("GET", `/profile/${encodeURIComponent(`@${me}:localhost`)}/displayname`, null);
  if (displayname) mine.push(displayname);
  mine.push(...(await a.locator(".chat-row, .chat-header b").allInnerTexts()).flatMap((t) => t.match(/bot-\w+/g) ?? []));

  // As the iPhone app does with the language from the phone's settings.
  await a.addInitScript(() => (window.kiteLanguage = "uk"));
  // Nothing should be on its way at that moment.
  await a.waitForTimeout(3000);
  await a.reload();
  await expect(a.locator("html")).toHaveAttribute("lang", "uk");
  await expect(a.locator(".tab-bar, .composer").first()).toBeVisible({ timeout: 30_000 });
  const all: Record<string, string[]> = {};
  const check = async (where: string) => {
    await a.waitForTimeout(450);
    const w = await wrong(a, mine);
    if (w.length) all[where] = w;
    if (process.env.SHOTS && w.length) console.log(where, w);
    if (process.env.SHOTS) await a.screenshot({ path: `${process.env.SHOTS}/uk-${Object.keys(shots).length.toString().padStart(2, "0")}.png` });
    shots[where] = true;
  };
  const shots: Record<string, boolean> = {};
  const back = () => goBack(a);
  const tab = (name: RegExp) => a.getByRole("navigation", { name: "Розділи" }).getByRole("button", { name }).click();

  // It opens where someone was, which takes a moment.
  await expect(a.locator(".composer:visible")).toBeVisible({ timeout: 15_000 });
  await back();
  await check("chats");
  await a.locator(".chat-row", { hasText: "Boathouse" }).click();
  await expect(a.locator(".composer:visible")).toBeVisible();
  await check("chat");
  await a.locator(".chat-header .chat-title:visible, .chat-header button:has(.avatar):visible").first().click();
  await check("chat info");
  await back();
  await back();
  for (const [name, pages] of [[/Контакти/, []], [/Дзвінки/, []], [/Вхідні/, ["Нещодавнє", "Згадки"]]] as const) {
    await tab(name);
    await check(String(name));
    for (const p of pages) {
      await a.getByRole("tab", { name: p }).click();
      await check(p);
    }
  }
  await tab(/Налаштування/);
  await check("settings");
  const pages = await a.locator(".mobile-root button.row:visible").evaluateAll((rows) => rows.map((r) => (r.querySelector(".row-title") ?? r).textContent!.trim()));
  expect(pages.length).toBeGreaterThan(8);
  for (const p of [...new Set(pages)]) {
    const row = a.locator(".mobile-root button.row:visible", { hasText: p }).first();
    if (/Збережене|Вийти|Додати обліковий/.test(p) || !(await row.count())) continue;
    await row.click();
    await a.waitForTimeout(500);
    await check(`settings: ${p}`);
    if (await a.locator(".sheet:visible, .dialog:visible").count()) await a.keyboard.press("Escape");
    if (!(await a.locator(".mobile-root:not([data-under])").count())) await back();
    await a.waitForTimeout(500);
  }
  await tab(/Чати/);
  await a.getByRole("button", { name: /Нове повідомлення/ }).first().click();
  await check("new message");
  await a.locator(".row", { hasText: "Нова група" }).click();
  await check("new group");
  expect(all).toEqual({});
});
