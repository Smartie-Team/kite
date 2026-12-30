import { test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { startRandomSession } from "./session";
import { World } from "./world";

/** The same ones every time, and one that nobody has tried yet. `SEED=123 pnpm exec playwright test random` repeats one. */
const seeds = process.env.SEED ? process.env.SEED.split(",").map(Number) : [1, 2, 3, Date.now() % 100_000];
for (const [i, seed] of seeds.entries()) {
  test(i < 3 || process.env.SEED ? `random session ${seed} ends with what's true` : "a new random session ends with what's true", async ({ browser }) => {
    test.setTimeout(300_000);
    const name = uniqueName("rita");
    const page = await newPage(browser);
    await signUp(page, name);
    const world = await World.create("localhost:8008", name);
    await startRandomSession(page, world, seed);
  });
}
