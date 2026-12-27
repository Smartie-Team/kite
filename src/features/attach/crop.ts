/** The geometry of the photo editor. Everything is a part of the picture's width and height, from 0 to 1. */
export interface Rect { x: number; y: number; w: number; h: number }
export interface Stroke {
  color: string;
  /** A part of the picture's longer side. */
  width: number;
  points: [number, number][];
}
/** Which sides a finger has hold of. All four move the whole frame. */
export interface Grip { left: boolean; top: boolean; right: boolean; bottom: boolean }
export const WHOLE: Rect = { x: 0, y: 0, w: 1, h: 1 };
const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

/** What lies `px`, `py` on the screen, when the frame is `box` there: a corner, an edge, the inside, or nothing. */
export function gripAt(px: number, py: number, box: Rect, reach = 26): Grip | null {
  if (px < box.x - reach || px > box.x + box.w + reach || py < box.y - reach || py > box.y + box.h + reach) return null;
  // In a tiny frame the middle must still be there to hold.
  const [rx, ry] = [Math.min(reach, box.w / 3), Math.min(reach, box.h / 3)];
  const grip = { left: px < box.x + rx, right: px > box.x + box.w - rx, top: py < box.y + ry, bottom: py > box.y + box.h - ry };
  return Object.values(grip).some(Boolean) ? grip : { left: true, top: true, right: true, bottom: true };
}

/** The frame after moving what is held by `dx`, `dy`. It stays inside the picture and at least `min` wide and high. */
export function dragFrame(from: Rect, grip: Grip, dx: number, dy: number, min: { w: number; h: number }): Rect {
  if (grip.left && grip.right && grip.top && grip.bottom) return { ...from, x: clamp(from.x + dx, 0, 1 - from.w), y: clamp(from.y + dy, 0, 1 - from.h) };
  let [left, top, right, bottom] = [from.x, from.y, from.x + from.w, from.y + from.h];
  if (grip.left) left = clamp(left + dx, 0, Math.max(0, right - min.w));
  if (grip.right) right = clamp(right + dx, Math.min(1, left + min.w), 1);
  if (grip.top) top = clamp(top + dy, 0, Math.max(0, bottom - min.h));
  if (grip.bottom) bottom = clamp(bottom + dy, Math.min(1, top + min.h), 1);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** The largest frame of this shape in the middle of the picture. `ratio` is width to height in pixels. */
export function framed(ratio: number, picture: { w: number; h: number }): Rect {
  const own = picture.w / picture.h;
  const [w, h] = ratio > own ? [1, own / ratio] : [ratio / own, 1];
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/** A quarter turn to the right. */
export const turnRect = (r: Rect): Rect => ({ x: 1 - r.y - r.h, y: r.x, w: r.h, h: r.w });
export const turnStroke = (s: Stroke): Stroke => ({ ...s, points: s.points.map(([x, y]) => [1 - y, x]) });
