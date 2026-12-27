import { describe, expect, it } from "vitest";
import { modelFor, MODELS, SPOKEN } from "@/speech/models";

describe("speech models", () => {
  it("prefers a model that is here, then one that covers the person's languages", () => {
    expect(modelFor("en", [], ["en-US", "uk-UA", "ru-RU"])?.id).toBe("en-ru-uk");
    expect(modelFor("en", [], ["en-US"])?.id).toBe("en-es-it-pt");
    expect(modelFor("en", ["en-fa"], ["en-US", "ru-RU"])?.id).toBe("en-fa");
    expect(modelFor("sk-SK", [])?.id).toBe("pl-cs-sk");
    expect(modelFor("xx", [])).toBeNull();
  });
  it("lists every language once, except where they are really two", () => {
    expect(SPOKEN.filter((l) => l.startsWith("ar"))).toEqual(["ar"]);
    expect(SPOKEN.filter((l) => l.startsWith("ku"))).toHaveLength(2);
    expect(SPOKEN.every((l) => MODELS.some((m) => m.langs.includes(l)))).toBe(true);
  });
});
