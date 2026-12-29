import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined }));
const { fillOf, inkOf } = await import("@/theme");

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
