import { describe, expect, it } from "vitest";
import { firstTime, readShared, toAdopt } from "@/matrix/settingsSync";
import { DEFAULTS } from "@/settings";

describe("settings on all devices", () => {
  it("takes only what Kite could have written", () => {
    expect(readShared({ quickReaction: "👍", accent: "red;}", wallpaper: "sky", hiddenTabs: ["calls", "settings"], textSize: 40, sendTyping: "no", time24h: null, other: 1 }))
      .toEqual({ quickReaction: "👍", wallpaper: "sky", time24h: null });
  });
  it("brings along what someone changed on a device, unless another one has set it", () => {
    const own = { ...DEFAULTS, quickReaction: "👍", accent: "#34a853", textSize: 20 };
    expect(firstTime(own, {})).toEqual(["quickReaction", "accent"]);
    expect(firstTime(own, { accent: DEFAULTS.accent })).toEqual(["quickReaction"]);
    expect(firstTime(DEFAULTS, {})).toEqual([]);
  });
  it("doesn't undo a change that's still on its way", () => {
    const server = { quickReaction: "👍", wallpaper: "sky", accent: DEFAULTS.accent };
    expect(toAdopt(DEFAULTS, server, [])).toEqual({ quickReaction: "👍", wallpaper: "sky" });
    expect(toAdopt(DEFAULTS, server, ["quickReaction"])).toEqual({ wallpaper: "sky" });
  });
});
