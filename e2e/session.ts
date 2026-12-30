import { expect, test, type Page } from "@playwright/test";
import { dice, expectTruth, mayLoseConnection, messagesIn, type Room, type Said, type World } from "./world";

/**
 * One person's afternoon with Kite, thrown with dice. Others write, edit, delete and mention. The person reads and answers in
 * Kite and on another device. The connection goes and comes back, and Kite starts again. After every few steps, once it's
 * quiet, the chat list has to say what's true. In the end every chat and thread has to hold what the server has.
 */
export async function startRandomSession(page: Page, world: World, seed: number, rounds = Number(process.env.ROUNDS ?? 14)): Promise<void> {
  await world.addRoom("Harbour");
  await world.addRoom("Orchard");
  await world.addRoom("", true);
  for (const room of world.rooms) await world.say(room, world.others[0]!, `hello-${room.direct ? "you" : room.name}`);
  await expect(page.locator(".chat-row")).toHaveCount(3, { timeout: 20_000 });

  const steps: string[] = [];
  mayLoseConnection(page);
  page.setDefaultTimeout(20_000);
  try {
    await session(page, world, seed, rounds, steps);
  } catch (e) {
    await test.info().attach("screen", { body: await page.screenshot(), contentType: "image/png" });
    throw e;
  } finally {
    await test.info().attach("steps", { body: steps.join("\n"), contentType: "text/plain" });
    if (process.env.STEPS) console.log(steps.map((s, i) => `STEP ${seed}.${i} ${s}`).join("\n"));
  }
}
async function session(page: Page, world: World, seed: number, rounds: number, steps: string[]): Promise<void> {
  const d = dice(seed);
  const why = () => `seed ${seed}, after: ${steps.slice(-14).join(" > ")}`;
  let n = 0;
  const text = () => `m${String(++n).padStart(3, "0")}`;
  let view: { room: Room; thread: string | null } | null = null;
  /** What Kite could know when the connection went. */
  let offline: Set<string> | null = null;
  let queued: { room: Room; body: string }[] = [];

  const chat = page.locator(".chat").first();
  const pane = page.locator(".info-pane");
  const rowOf = (room: Room) => page.locator(`.chat-row[data-id="${room.id}"]`);
  const known = (said: Said[]) => said.filter((m) => !m.deleted && (!offline || offline.has(m.id)));
  /** Everything that's open has been looked at to its end. */
  const lookToTheEnd = async () => {
    if (!view) return;
    const { room, thread } = view;
    room.gap = false;
    for (const place of thread ? [thread, "main"] : ["main"]) {
      const box = place === "main" ? chat : pane;
      const said = (await world.said(room)).filter((m) => (m.thread ?? "main") === place);
      const last = known(said).at(-1);
      if (!last) continue;
      await expect.poll(async () => {
        const down = box.locator(".to-bottom[aria-label^='Go to newest']").last();
        if (await down.isVisible()) await down.click({ timeout: 1000 }).catch(() => undefined);
        return box.locator(`.message[data-id="${last.id}"]`).evaluateAll(([m]) => {
          m?.scrollIntoView({ block: "end" });
          return !!m;
        });
      }, { message: `${why()}: ${last.body} in ${room.name} can be seen`, timeout: 20_000 }).toBe(true);
      // It may have been read further than that on the other device. Reading never goes back.
      if (said.indexOf(last) > said.findIndex((m) => m.id === room.read.get(place))) room.read.set(place, last.id);
    }
    // Kite waits a moment before it takes something as read.
    await page.waitForTimeout(900);
  };
  const leave = async () => {
    if (!view) return;
    await lookToTheEnd();
    await page.locator(".chat-list-pane").first().hover();
    // Each one goes back to what was open before: a thread, the one before it, the chat.
    for (let i = 0; i < 20 && (await page.locator(".chat .composer").first().isVisible()); i++) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
    }
    await expect(page.locator(".chat .composer")).toHaveCount(0);
    view = null;
  };
  const enter = async (room: Room) => {
    if (view?.room === room) return;
    await lookToTheEnd();
    await rowOf(room).click();
    await expect(page.locator(".chat-header").first()).toContainText(room.name);
    view = { room, thread: null };
    await lookToTheEnd();
  };
  const comeBack = async () => {
    await page.context().setOffline(false);
    offline = null;
    // Synapse knows how many came in a gap. Tuwunel only knows if nobody did anything there from another device.
    if (world.server !== "localhost:8008") for (const r of world.rooms) r.gap = true;
    for (const q of queued) await expect.poll(async () => (await world.said(q.room)).filter((m) => m.body === q.body).length, { message: `${why()}: ${q.body} arrives once`, timeout: 40_000 }).toBe(1);
    queued = [];
  };

  const act = async (): Promise<void> => {
    const room = d.pick(world.rooms);
    const said = await world.said(room);
    const alive = said.filter((m) => !m.deleted);
    const roots = new Set(said.flatMap((m) => m.thread ?? []));
    // A thread has a way in while there's anything in it.
    const shown = new Set(alive.flatMap((m) => m.thread ?? []));
    const main = alive.filter((m) => !m.thread);
    const other = room.direct ? world.others[0]! : d.pick(world.others);
    const step = (s: string) => steps.push(`${s} (${room.name})`);
    const kind = d.below(100);
    if (kind < 26) {
      const body = text();
      const mention = !room.direct && d.chance(0.25);
      step(`${other.name.slice(0, 3)} says ${body}${mention ? " with a mention" : ""}`);
      await world.say(room, other, body, { mention });
    } else if (kind < 44 && main.length) {
      const root = roots.size && d.chance(0.6) ? d.pick([...roots]) : d.pick(main).id;
      if (!main.some((m) => m.id === root)) return act();
      const body = text();
      const mention = !room.direct && d.chance(0.25);
      step(`${other.name.slice(0, 3)} answers ${said.find((m) => m.id === root)!.body} in its thread: ${body}${mention ? " with a mention" : ""}`);
      await world.say(room, other, body, { thread: root, mention });
    } else if (kind < 50 && alive.length) {
      const m = d.pick(alive);
      step(`${m.body} is edited`);
      await world.edit(room, m, `${m.body.slice(0, 4)}-edited${text()}`);
    } else if (kind < 57) {
      const free = alive.filter((m) => !roots.has(m.id));
      if (free.length < 2 || main.filter((m) => !roots.has(m.id)).length < 2) return act();
      const m = d.chance(0.6) ? free.at(-1)! : d.pick(free);
      step(`${m.body} is deleted`);
      await world.remove(room, m);
    } else if (kind < 61 && alive.length) {
      const m = d.pick(alive);
      const by = d.chance(0.3) ? world.me : other;
      step(`${by === world.me ? "own phone" : by.name.slice(0, 3)} reacts to ${m.body}`);
      await world.react(room, by, m, "👍").catch(() => undefined);
    } else if (kind < 66) {
      const body = text();
      const root = roots.size && d.chance(0.5) ? d.pick([...roots]) : null;
      step(`own phone says ${body}${root ? " in a thread" : ""}`);
      const id = await world.say(room, world.me, body, { thread: root });
      // Every app says so when it sends something. truth.spec.ts has one that doesn't.
      await world.readElsewhere(room, { id, thread: root });
    } else if (kind < 73 && alive.length) {
      const m = d.chance(0.6) ? alive.at(-1)! : d.pick(alive);
      const place = said.filter((x) => (x.thread ?? "main") === (m.thread ?? "main"));
      // Reading never goes back.
      if (place.indexOf(m) <= place.findIndex((x) => x.id === room.read.get(m.thread ?? "main"))) return act();
      step(`own phone reads up to ${m.body}`);
      await world.readElsewhere(room, m);
    } else if (kind < 82) {
      step("opens the chat");
      await enter(room);
    } else if (kind < 85) {
      if (!view) return act();
      steps.push(`leaves ${view.room.name}`);
      await leave();
    } else if (kind < 90 && main.some((m) => shown.has(m.id) && (!offline || offline.has(m.id)))) {
      if (offline) return act(); // A thread that was never opened isn't on the device.
      const root = d.pick(main.filter((m) => shown.has(m.id)));
      step(`opens the thread of ${root.body}`);
      await enter(room);
      if (view!.thread) await lookToTheEnd();
      if (view!.thread !== root.id) {
        await chat.locator(`.message[data-id="${root.id}"] .comments`).click();
        view = { room, thread: root.id };
      }
      await lookToTheEnd();
    } else if (kind < 95) {
      if (!view) return act();
      const inThread = !!view.thread && d.chance(0.5);
      const body = text();
      steps.push(`Kite says ${body} in ${view.room.name}${inThread ? ", in the thread" : ""}`);
      await lookToTheEnd();
      const box = (inThread ? pane : chat).locator(".composer textarea").last();
      await box.fill(body);
      await box.press("Enter");
      const wait = { room: view.room, body };
      if (offline) queued.push(wait);
      else await expect.poll(async () => (await world.said(wait.room)).filter((m) => m.body === body).length, { message: `${why()}: ${body} arrives once`, timeout: 20_000 }).toBe(1);
    } else if (kind < 98) {
      if (offline) {
        steps.push("connection back");
        await comeBack();
      } else {
        await lookToTheEnd();
        await expectTruth(page, world, why());
        steps.push("connection lost");
        await page.context().setOffline(true);
        // The request for news that's already waiting may still get its answer. This uses it up.
        const body = text();
        const last = await world.say(room, other, body);
        await page.waitForTimeout(1000);
        offline = new Set((await Promise.all(world.rooms.map((r) => world.said(r)))).flat().map((m) => m.id));
        if (!(await rowOf(room).locator(".preview").innerText()).includes(body)) offline.delete(last);
      }
    } else {
      if (offline) return act();
      steps.push("Kite starts again");
      await lookToTheEnd();
      await page.reload();
      for (const r of world.rooms) r.gap = true;
      await expect(page.locator(".chat-row").first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(500);
      const open = view as { room: Room; thread: string | null } | null;
      if (open && !(await page.locator(".chat .composer").first().isVisible())) await rowOf(open.room).click();
      if (open) view = { room: open.room, thread: open.thread && (await pane.locator(".composer").isVisible()) ? open.thread : null };
      if (!open && (await page.locator(".chat .composer").first().isVisible())) throw new Error(`${why()}: opens a chat by itself`);
    }
  };

  for (let i = 0; i < rounds; i++) {
    for (let k = 1 + d.below(5); k; k--) await act();
    if (offline) continue;
    await lookToTheEnd();
    await expectTruth(page, world, why());
  }
  if (offline) (steps.push("connection back"), await comeBack(), await lookToTheEnd());
  await expectTruth(page, world, why());
  await leave();

  // Every chat and thread holds what the server has.
  for (const room of world.rooms) {
    steps.push(`looks through ${room.name}`);
    await enter(room);
    const said = (await world.said(room)).filter((m) => !m.deleted);
    const same = (place: string, want: Said[]) => expect.poll(async () => {
      await page.locator(`${place} .message`).first().scrollIntoViewIfNeeded().catch(() => undefined);
      return (await messagesIn(page, place)).map((m) => [m.id, want.find((w) => w.id === m.id && m.text.includes(w.body))?.body ?? m.text]);
    }, { message: `${why()}: ${place}`, timeout: 20_000 }).toEqual(want.map((m) => [m.id, m.body]));
    await same(".chat", said.filter((m) => !m.thread));
    for (const root of said.filter((m) => said.some((x) => x.thread === m.id))) {
      await chat.locator(`.message[data-id="${root.id}"] .comments`).click();
      view = { room, thread: root.id };
      await same(".info-pane", [root, ...said.filter((m) => m.thread === root.id)]);
      await lookToTheEnd();
    }
    await leave();
  }
  await expectTruth(page, world, why());
}
