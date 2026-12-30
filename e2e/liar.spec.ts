import { expect, test, type Page } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { expectTruth, World, type Person, type Room } from "./world";

/**
 * Tests of the tests: a comparison that can't fail says nothing. Here the server's news lose one thing on their way to Kite,
 * and the comparison with the truth has to notice.
 */
type Event = { type: string; content: { body?: string; "m.relates_to"?: { rel_type?: string } } };
interface Joined { timeline?: { events: Event[] }; ephemeral?: { events: Event[] } }
interface Lie { what: string; loses: (room: Joined) => void; does: (world: World, room: Room, ann: Person) => Promise<unknown> }
const without = (list: { events: Event[] } | undefined, gone: (e: Event) => boolean) => list && (list.events = list.events.filter((e) => !gone(e)));

const LIES: Lie[] = [
  { what: "a message", loses: (r) => without(r.timeline, (e) => e.content.body === "Two"), does: (w, room, ann) => w.say(room, ann, "Two") },
  { what: "a deletion", loses: (r) => without(r.timeline, (e) => e.type === "m.room.redaction"), does: async (w, room) => w.remove(room, (await w.said(room)).at(-1)!) },
  { what: "an edit", loses: (r) => without(r.timeline, (e) => e.content["m.relates_to"]?.rel_type === "m.replace"), does: async (w, room) => w.edit(room, (await w.said(room)).at(-1)!, "Other") },
  { what: "what was read on another device", loses: (r) => without(r.ephemeral, (e) => e.type === "m.receipt"), does: async (w, room) => w.readElsewhere(room, (await w.said(room)).at(-1)!) },
  { what: "a reply in a thread", loses: (r) => without(r.timeline, (e) => e.content.body === "Aside"), does: async (w, room, ann) => w.say(room, ann, "Aside", { thread: (await w.said(room))[0]!.id }) },
];

async function lose(page: Page, how: Lie["loses"]): Promise<void> {
  await page.route(/\/sync\?/, async (route) => {
    const res = await route.fetch().catch(() => null);
    if (!res) return route.abort().catch(() => undefined);
    const body = await res.json() as { rooms?: { join?: Record<string, Joined> } };
    Object.values(body.rooms?.join ?? {}).forEach(how);
    await route.fulfill({ response: res, json: body }).catch(() => undefined);
  });
}

for (const lie of LIES) {
  test(`the comparison notices when ${lie.what} gets lost`, async ({ browser }) => {
    // Its own cache in between would hide the requests from the test in WebKit.
    const page = await newPage(browser, { serviceWorkers: "block" });
    const name = uniqueName("lena");
    await signUp(page, name);
    const world = await World.create("localhost:8008", name);
    const room = await world.addRoom("Harbour");
    const ann = world.others[0]!;
    await world.say(room, ann, "One");
    await expectTruth(page, world, "before anything is lost");
    await lose(page, lie.loses);
    // The request that's already waiting isn't caught. This uses it up.
    await world.say(room, ann, "Zero");
    await expectTruth(page, world, "still nothing lost");
    await lie.does(world, room, ann);
    await expect(expectTruth(page, world, "", 4000)).rejects.toThrow();
  });
}
