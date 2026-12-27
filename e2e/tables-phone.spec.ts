import { expect, test } from "@playwright/test";
import { drag, message, newPage, signUp, uniqueName } from "./helpers";

const API = "http://localhost:8008/_matrix/client/v3";
async function call(method: string, path: string, token: string | null, body?: object): Promise<Record<string, string>> {
  const res = await fetch(API + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
  return (await res.json()) as Record<string, string>;
}

test("words in a table stay whole, and a table that's too wide moves under the finger", async ({ browser }) => {
  const name = uniqueName("tara");
  const a = await newPage(browser);
  await signUp(a, name);
  const { access_token: bot } = await call("POST", "/register", null, { username: uniqueName("bot"), password: "correct horse battery", auth: { type: "m.login.dummy" } });
  const { room_id } = await call("POST", "/createRoom", bot!, { name: "Numbers", preset: "private_chat", invite: [`@${name}:localhost`] });
  await a.locator(".chat-row:visible", { hasText: "Numbers" }).click();
  await a.getByRole("button", { name: /^(Accept|Join)/ }).click();
  const table = (rows: string[][]) => `<table>${rows.map((r, i) => `<tr>${r.map((c) => (i ? `<td>${c}</td>` : `<th>${c}</th>`)).join("")}</tr>`).join("")}</table>`;
  const say = (body: string, rows: string[][]) => call("PUT", `/rooms/${encodeURIComponent(room_id!)}/send/m.room.message/${body}`, bot!, { msgtype: "m.text", body, format: "org.matrix.custom.html", formatted_body: `<p>${body}</p>${table(rows)}` });
  await say("Small", [["", "Помилки"], ["Українська", "8"]]);
  await say("Wide", [["", "Помилки в словах, перший", "Помилки, другий", "Час на кліп, перший / другий", "Розпізнавання"], ["Українська", "8 з 116 (6,9%)", "13 (11,2%)", "1,0 с / 44,7 с", "порожньо"], ["Польська", "4 з 126 (3,2%)", "17 (13,5%)", "0,8 с / 34,4 с", "порожньо"]]);
  await expect(message(a, "Wide")).toBeVisible({ timeout: 15_000 });
  await a.waitForTimeout(500);
  await a.screenshot({ path: `${process.env.SHOTS ?? "test-results"}/table-phone.png` });

  // One word is one line.
  const lines = (text: string) => a.locator("td", { hasText: text }).last().evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
  });
  expect(await lines("Українська")).toBe(1);
  expect(await lines("Польська")).toBe(1);
  const wide = a.locator(".message table").last();
  const over = await wide.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(over).toBeGreaterThan(40);
  const small = a.locator(".message table").first();
  expect(await small.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  // The chat itself doesn't get wider.
  expect(await a.locator(".timeline").last().evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

  // While there's more to see, a finger to the left is for the table. At its end, and on a small one, it answers.
  await drag(wide.locator("td").nth(1), 260, 120);
  await a.waitForTimeout(400);
  await expect(a.locator(".composer")).not.toContainText("Wide");
  await wide.evaluate((el) => (el.scrollLeft = el.scrollWidth));
  await drag(wide.locator("td").nth(3), 260, 120);
  await expect(a.locator(".composer")).toContainText("Wide");
});
