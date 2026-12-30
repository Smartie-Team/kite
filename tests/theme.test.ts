import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined }));
const { fillOf, inkOf, sizesFor } = await import("@/theme");

const light = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

describe("the accent colour as text", () => {
  it("reads well on a light page whatever colour someone picks", () => {
    for (const c of ["#3a78e8", "#34a853", "#f2803d", "#14a3a8", "#ffff00", "#ffffff"]) expect(contrast(inkOf(c), "#f4f3ef")).toBeGreaterThanOrEqual(4.5);
  });
  it("carries white words on a button", () => {
    for (const c of ["#3a78e8", "#34a853", "#f2803d", "#14a3a8"]) expect(contrast(fillOf(c), "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(fillOf("#ffff00")).toBe("#ffff00");
  });
  it("leaves a colour alone that's dark enough", () => {
    expect(inkOf("#1b3a8c")).toBe("#1b3a8c");
  });
});

describe("the text size", () => {
  const own = { systemTextSize: true, textSize: 20 };
  it("follows the iPhone, up to what fits", () => {
    expect(sizesFor(own, 17, true)).toEqual({ text: 16, ui: 1 });
    expect(sizesFor(own, 14, true)).toEqual({ text: 13, ui: 0.82 });
    expect(sizesFor(own, 23, true)).toEqual({ text: 22, ui: 1.35 });
    expect(sizesFor(own, 53, true)).toEqual({ text: 34, ui: 1.4 });
  });
  it("is one's own choice everywhere else, or when someone wants it", () => {
    expect(sizesFor(own, 23, false)).toEqual({ text: 20, ui: 1 });
    expect(sizesFor({ ...own, systemTextSize: false }, 23, true)).toEqual({ text: 20, ui: 1 });
  });
});
