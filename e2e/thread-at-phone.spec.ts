import { devices, test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { threadMentions } from "./threadMentions";

test("the @ button leads through the mentions in a thread", async ({ browser }) => {
  const name = uniqueName("olive");
  const a = await newPage(browser, devices["iPhone 15"]);
  await signUp(a, name);
  await threadMentions(a, `@${name}:localhost`, "localhost:8008", true);
});
