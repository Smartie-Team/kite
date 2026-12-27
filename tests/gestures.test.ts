import { describe, expect, it } from "vitest";
import { goesBack, speed, stretch, landsOnNext, edgeOf } from "@/ui/gestures";

describe("gestures", () => {
  it("follows the finger, then resists without ever stopping dead", () => {
    expect(stretch(30, 45)).toBe(30);
    expect(stretch(45, 45)).toBe(45);
    expect(stretch(100, 45)).toBeGreaterThan(stretch(80, 45));
    expect(stretch(100, 45)).toBeLessThan(100);
    expect(stretch(10_000, 45)).toBeLessThan(45 + 90);
  });
  it("measures only the last moments, so a pause counts as a stop", () => {
    const flick = [{ x: 0, t: 0 }, { x: 40, t: 40 }, { x: 80, t: 80 }];
    expect(speed(flick, 80)).toBeCloseTo(1);
    expect(speed(flick, 400)).toBe(0);
    expect(speed([], 0)).toBe(0);
  });
  it("goes back when the screen would coast past the middle", () => {
    expect(goesBack(220, 0, 400)).toBe(true);
    expect(goesBack(120, 0, 400)).toBe(false);
    expect(goesBack(80, 1, 400)).toBe(true);
    // Far across, but the finger is already returning.
    expect(goesBack(300, -0.5, 400)).toBe(false);
  });
});

it("letting go between two pages follows a moving finger, and otherwise the nearer page", () => {
  expect(landsOnNext(-40, -300, 390)).toBe(true);
  expect(landsOnNext(40, 300, 390)).toBe(true);
  // Turned back before letting go.
  expect(landsOnNext(-250, 200, 390)).toBe(false);
  expect(landsOnNext(-150, 0, 390)).toBe(false);
  expect(landsOnNext(-200, 0, 390)).toBe(true);
});

it("the edge of a row that belongs to its buttons is a sixth, within limits", () => {
  expect(edgeOf(390)).toBe(65);
  expect(edgeOf(90)).toBe(22);
  expect(edgeOf(1000)).toBe(80);
});
