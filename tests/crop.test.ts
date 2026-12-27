import { expect, it } from "vitest";
import { dragFrame, framed, gripAt, turnRect, turnStroke, WHOLE, type Rect } from "@/features/attach/crop";

const min = { w: 0.1, h: 0.1 };
const near = (a: Rect, b: Rect) => (["x", "y", "w", "h"] as const).forEach((k) => expect(a[k]).toBeCloseTo(b[k]));

it("a finger takes the corner, the edge or the whole frame", () => {
  const box = { x: 100, y: 100, w: 200, h: 200 };
  expect(gripAt(95, 105, box)).toEqual({ left: true, top: true, right: false, bottom: false });
  expect(gripAt(200, 310, box)).toEqual({ left: false, top: false, right: false, bottom: true });
  expect(gripAt(200, 200, box)).toEqual({ left: true, top: true, right: true, bottom: true });
  expect(gripAt(20, 200, box)).toBeNull();
  expect(gripAt(115, 115, { x: 100, y: 100, w: 30, h: 30 })).toEqual({ left: true, top: true, right: true, bottom: true });
});
it("the frame stays inside the picture and never closes", () => {
  const corner = { left: true, top: true, right: false, bottom: false };
  near(dragFrame(WHOLE, corner, 0.25, 0.5, min), { x: 0.25, y: 0.5, w: 0.75, h: 0.5 });
  near(dragFrame(WHOLE, corner, -1, -1, min), WHOLE);
  near(dragFrame(WHOLE, corner, 5, 5, min), { x: 0.9, y: 0.9, w: 0.1, h: 0.1 });
  const all = { left: true, top: true, right: true, bottom: true };
  near(dragFrame({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, all, 1, -1, min), { x: 0.5, y: 0, w: 0.5, h: 0.5 });
});
it("a shape fits the picture as large as it can", () => {
  near(framed(1, { w: 400, h: 200 }), { x: 0.25, y: 0, w: 0.5, h: 1 });
  near(framed(16 / 9, { w: 900, h: 900 }), { x: 0, y: 7 / 32, w: 1, h: 9 / 16 });
});
it("four turns bring everything back", () => {
  const r = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
  near(turnRect(r), { x: 0.4, y: 0.1, w: 0.4, h: 0.3 });
  near(turnRect(turnRect(turnRect(turnRect(r)))), r);
  // Top left goes to top right.
  expect(turnStroke({ color: "#fff", width: 0.01, points: [[0, 0]] }).points).toEqual([[1, 0]]);
});
