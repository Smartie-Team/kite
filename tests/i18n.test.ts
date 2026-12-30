import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pick, plural, translate } from "@/i18n";
import { MANY, MENU, UK } from "@/uk";
import { wordsInSource } from "./words";

/** What translate(`Leave ${noun}`) can turn into. */
const NOUNS = ["group", "channel", "space"];
const BUILT: Record<string, string[]> = {
  "Open *": ["photo", "video"], "Choose *": ["photo", "video"],
  "Type this number on the *.": ["new device", "signed-in device"], "Type the number the * shows.": ["new device", "signed-in device"],
  "Leave *": ["chat", ...NOUNS], "Report *": NOUNS, "New *": NOUNS, "Create a *": NOUNS, "** name": ["Group", "Channel", "Space"], "* info": ["Group", "Channel", "Space"],
  "Edit *": ["chat", ...NOUNS], "Close * for everyone": ["chat", ...NOUNS], "Close this *?": ["chat", ...NOUNS],
  "Declined *": ["call", "video call"], "Cancelled *": ["call", "video call"], "Missed *": ["call", "video call"],
  "* *": ["Outgoing call", "Outgoing video call", "Incoming call", "Incoming video call"],
};
const used = wordsInSource();
const built = used.built.flatMap((b) => (BUILT[b] ?? [`unknown: ${b}`]).map((w) => (b === "* *" ? w : b.replace(/\*+/, w))));
const wanted = new Set([...used.keys.keys(), ...built]);
const holes = (s: string) => (s.match(/\{\d+\}/g) ?? []).sort();

describe("Ukrainian", () => {
  it("has every text", () => expect([...wanted].filter((k) => !(k in UK))).toEqual([]));
  it("has nothing that's no longer used", () => expect(Object.keys(UK).filter((k) => !wanted.has(k))).toEqual([]));
  it("keeps the names and numbers in every sentence", () => expect(Object.entries(UK).filter(([k, v]) => String(holes(k)) !== String(holes(v))).map(([k]) => k)).toEqual([]));
  it("keeps the spaces around parts of a sentence", () => expect(Object.entries(UK).filter(([k, v]) => /^ /.test(k) !== /^ /.test(v) || / $/.test(k) !== / $/.test(v)).map(([k]) => k)).toEqual([]));
  it("counts everything that's counted", () => {
    expect([...used.counted.keys()].filter((w) => !(w in MANY))).toEqual([]);
    expect(Object.keys(MANY).filter((w) => !used.counted.has(w))).toEqual([]);
  });
});

/** What String(localized: "🖼 \(n) photos") looks up. */
const swift = globSync("ios/App/{App,Notify,Share}/*.swift").flatMap((f) => [...readFileSync(f, "utf8").matchAll(/String\(localized: "((?:[^"\\]|\\\([^)]*\))*)"\)/g)].map((m) => m[1]!.replace(/\\\(([^)]*)\)/g, (_, v: string) => (v === "n" ? "%lld" : "%@"))));
const strings = (f: string) => Object.fromEntries([...readFileSync(f, "utf8").matchAll(/^"(.*?)" = "(.*)";$/gm)].map((m) => [m[1]!, m[2]!]));
const asks = (f: string) => [...new Set([...readFileSync(f, "utf8").matchAll(/<key>(NS\w+UsageDescription)<\/key>/g)].map((m) => m[1]!))].sort();

describe("what the apps say outside the page", () => {
  it("has notifications and the share sheet in Ukrainian", () => {
    const uk = strings("ios/App/App/uk.lproj/Localizable.strings");
    expect(swift.length).toBeGreaterThan(40);
    expect(Object.keys(uk).sort()).toEqual([...new Set(swift)].sort());
    expect(Object.entries(uk).filter(([k, v]) => String(k.match(/%\w+|%@/g)) !== String(v.match(/%\w+|%@/g)))).toEqual([]);
  });
  it("asks for access in Ukrainian", () => {
    expect(Object.keys(strings("ios/App/App/uk.lproj/InfoPlist.strings")).sort()).toEqual(asks("ios/App/App/Info.plist"));
    expect(Object.keys(strings("src-tauri/uk.lproj/InfoPlist.strings")).sort()).toEqual(asks("src-tauri/Info.plist"));
  });
  it("has the Mac's menu bar in Ukrainian", () => {
    const menu = [...readFileSync("src-tauri/src/main.rs", "utf8").matchAll(/(?:said|title)\("([^"]+)"\)|item\("[^"]+", "([^"]+)"/g)].map((m) => m[1] ?? m[2]!);
    expect(Object.keys(MENU).sort()).toEqual([...new Set(menu)].sort());
  });
});

describe("words on the screen", () => {
  it("come out in the language, or in English where there's no translation", () => {
    expect(translate("Leave channel", [], "uk")).toBe("Вийти з каналу");
    expect(translate("{0} invited {1}", ["Ada", "Bo"], "uk")).toBe("Ada запрошує Bo");
    expect(translate("Nobody wrote this {0}", ["x"], "uk")).toBe("Nobody wrote this x");
    expect(translate("Name#person", [], "en")).toBe("Name");
    // What someone wrote never counts as part of the sentence.
    expect(translate("Reply to {0}", ["{0} $& #x"], "en")).toBe("Reply to {0} $& #x");
  });
  it("count the way Ukrainian does", () => {
    expect([1, 2, 5, 11, 21, 22, 112].map((n) => plural(n, "chat", undefined, "uk"))).toEqual(["1 чат", "2 чати", "5 чатів", "11 чатів", "21 чат", "22 чати", "112 чатів"]);
    expect([1, 2].map((n) => plural(n, "reply", "replies", "en"))).toEqual(["1 reply", "2 replies"]);
  });
  it("are in the first language someone reads that Kite has", () => {
    expect(pick(null, ["uk-UA", "en"])).toBe("uk");
    expect(pick(null, ["pl", "uk", "en"])).toBe("uk");
    expect(pick(null, ["de-DE"])).toBe("en");
    expect(pick("en", ["uk"])).toBe("en");
    expect(pick("tlh", ["uk"])).toBe("uk");
  });
});
