import { test } from "@playwright/test";
import { newPage, signUp, uniqueName } from "./helpers";
import { strayAnswers } from "./strays";

// Every 30 seconds Synapse sums up its counts, and what arrives in that moment is sometimes counted twice: it then says 2
// for a chat with one unread message, and Kite shows what the server says.
test.describe.configure({ retries: 2 });

test("an answer to a threaded message that isn't marked as threaded doesn't leave a chat unread", async ({ browser }) => {
  const name = uniqueName("otis");
  const page = await newPage(browser);
  await signUp(page, name);
  await strayAnswers(page, `@${name}:localhost`, "localhost:8008");
});
