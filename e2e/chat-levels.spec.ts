import { test } from "@playwright/test";
import { chatLevels } from "./chatLevels";
import { newPage, signUp, uniqueName } from "./helpers";

test("a group notifies about everything, mentions only, or nothing", async ({ browser }) => {
  const name = uniqueName("otto");
  const a = await newPage(browser);
  await signUp(a, name);
  await chatLevels(a, `@${name}:localhost`, "localhost:8008");
});
