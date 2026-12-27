import { describe, expect, it } from "vitest";
import { sideways } from "@/ui/gestures";
import { RevealMotion } from "@/ui/revealMotion";
import { Spring } from "@/ui/spring";

const row = () => new RevealMotion({ width: 390, button: 50, count: 3 }); // Opens to 190, runs from 210 on.
const run = (m: RevealMotion, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 120) m.advance(1 / 120); };
const swipe = (m: RevealMotion, to: number, velocity = 0) => (m.begin(), m.change(to), m.end(to, velocity));

describe("swiping a row", () => {
  it("opens past half way or with a flick, and closes otherwise", () => {
    for (const [to, velocity, open] of [[100, 0, true], [80, 0, false], [30, 400, true], [150, -400, false]] as const) {
      const m = row();
      swipe(m, to, velocity);
      run(m, 3);
      expect([to, velocity, m.state, Math.round(m.body.value)]).toEqual([to, velocity, open ? "open" : "closed", open ? 190 : 0]);
    }
  });
  it("runs the outermost button only when let go past the threshold", () => {
    expect(swipe(row(), 260)).toBe(true);
    expect(swipe(row(), 190)).toBe(false);
    const m = row();
    m.begin();
    m.change(260);
    expect(m.armed).toBe(true);
    m.change(150); // Changed their mind.
    expect(m.armed).toBe(false);
    expect(m.end(150, 0)).toBe(false);
  });
  it("never runs anything when the system takes the touch away", () => {
    const m = row();
    m.begin();
    m.change(300);
    expect(m.end(300, 900, true)).toBe(false);
    run(m, 3);
    expect(m.state).toBe("closed");
  });
  it("can be caught while it moves, without a jump", () => {
    const m = row();
    swipe(m, 120, 500);
    run(m, 0.08);
    const at = m.body.value;
    m.begin();
    m.change(0);
    m.advance(1 / 120);
    expect(Math.abs(m.body.value - at)).toBeLessThan(15);
  });
  it("brings the buttons in one after another, from the edge", () => {
    const m = row();
    const [a, b, c] = m.buttons(110, 0).map((x) => x.scale) as [number, number, number];
    expect(a).toBe(1);
    expect(b).toBeGreaterThan(c);
    expect(m.buttons(190, 0).every((x) => x.scale === 1)).toBe(true);
  });
});

it("a spring gives the same path at 60 and 120 frames a second", () => {
  const [slow, fast] = [new Spring(0, 0.5, 0.8, 100), new Spring(0, 0.5, 0.8, 100)];
  for (let i = 0; i < 12; i++) slow.advance(1 / 60);
  for (let i = 0; i < 24; i++) fast.advance(1 / 120);
  expect(slow.value).toBeCloseTo(fast.value, 6);
});

it("scrolling isn't taken for a swipe", () => {
  expect(sideways(1, 1)).toBeNull();
  expect(sideways(-6, 1)).toBe(true);
  expect(sideways(2, 6)).toBe(false);
  expect(sideways(7, 9)).toBe(false);
});
