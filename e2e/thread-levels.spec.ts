import { test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { threadLevels } from "./threadLevels";

test("a thread can notify about everything, about mentions or about nothing, whatever its chat does", async ({ browser }) => {
  const name = uniqueName("ida");
  const page = await newPage(browser);
  await signUp(page, name);
  await threadLevels(page, `@${name}:localhost`, "localhost:8008");
});
