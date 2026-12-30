import { test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { SCENES, setScene } from "./scenes";
import { World } from "./world";

for (const [title, play] of Object.entries(SCENES)) {
  test(title, async ({ browser }) => {
    const page = await newPage(browser, { serviceWorkers: "block" });
    const name = uniqueName("rita");
    await signUp(page, name);
    await play(await setScene(page, await World.create("localhost:8008", name)));
  });
}
