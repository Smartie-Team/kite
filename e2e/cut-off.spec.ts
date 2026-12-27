import { test } from "@playwright/test";
import { cutOff, type Cut } from "./cutOff";
import { newPage, signUp, uniqueName } from "./helpers";

for (const cut of ["before the server has it", "before the answer", "before the news"] satisfies Cut[]) for (const inThread of [false, true]) {
  test(`an app that's thrown away ${cut} doesn't hold up ${inThread ? "a thread" : "a chat"}`, async ({ browser }) => {
    const name = uniqueName("cut");
    const a = await newPage(browser);
    await signUp(a, name);
    await cutOff(a, `@${name}:localhost`, "localhost:8008", cut, inThread);
  });
}
