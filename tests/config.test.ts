import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { APP_HOMEPAGE, URL_SCHEME } from "@/config";

// Homeservers refuse to sign the apps in when these don't match.
it("uses a callback scheme that is the homepage's host in reverse", () => {
  const reversed = new URL(APP_HOMEPAGE).hostname.split(".").reverse().join(".");
  expect(`${URL_SCHEME}.`.startsWith(`${reversed}.`)).toBe(true);
});
it("registers that scheme on the iPhone and the Mac", () => {
  expect(readFileSync("ios/App/App/Info.plist", "utf8")).toContain(`<string>${URL_SCHEME}</string>`);
  expect(JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).plugins["deep-link"].desktop.schemes).toContain(URL_SCHEME);
});
