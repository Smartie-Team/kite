/** How far something moves when the finger is `raw` pixels along: with the finger up to `limit`, then ever more slowly. */
export function stretch(raw: number, limit: number, room = 90): number {
  if (raw <= limit) return raw;
  const extra = (raw - limit) * 0.5;
  return limit + (extra * room) / (extra + room);
}

export interface Sample { x: number; t: number }
/** Speed in pixels per millisecond over the last moments, so a pause before letting go counts as a stop. */
export function speed(samples: Sample[], now: number): number {
  const recent = samples.filter((s) => now - s.t <= 100);
  const [a, b] = [recent[0], recent.at(-1)];
  return a && b && b.t > a.t ? (b.x - a.x) / (b.t - a.t) : 0;
}

/** Whether letting go here finishes going back: where the screen would coast to decides, not only where it is. */
export function goesBack(dx: number, velocity: number, width: number): boolean {
  if (velocity < -0.1) return false;
  return dx + velocity * 180 > width / 2;
}

/**
 * Whether letting go here goes on to the next page. Telegram's rule: a finger that still moves decides by where it's going,
 * one that has stopped by whether it's past the middle. The speed is in pixels per second.
 */
export function landsOnNext(dx: number, velocity: number, width: number): boolean {
  if (Math.abs(velocity) > 10) return velocity > 0 === dx > 0;
  return Math.abs(dx) > width / 2;
}

/**
 * How much of each side of a row belongs to the buttons behind it. A finger that starts further in moves the pages instead.
 * Telegram takes a sixth of the width too.
 */
export const edgeOf = (width: number): number => Math.max(22, Math.min(80, width / 6));

/** Things that use a sideways finger themselves keep it. A wide table does as long as it has more to show on that side. */
export function keepsSideways(target: Element | null, root: Element, finger: "right" | "left" = "right"): boolean {
  const own = target?.closest("input, textarea, [contenteditable], [role=slider], [data-grip], .map, .composer");
  if (own && root.contains(own)) return true;
  for (let el = target; el && el !== root; el = el.parentElement) {
    const more = finger === "right" ? el.scrollLeft : el.scrollWidth - el.clientWidth - el.scrollLeft;
    if (more > 0.9 && el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

/**
 * Whether a finger goes sideways, or null while that can't be told yet. The rule is Telegram's: a clear direction counts
 * from the first pixels, an unclear one is decided after ten.
 */
export function sideways(dx: number, dy: number): boolean | null {
  const [x, y] = [Math.abs(dx), Math.abs(dy)];
  if (Math.hypot(x, y) > 10) return x >= y;
  if (y > 3 && y > x * 2) return false;
  if (x > 3 && x > y * 2) return true;
  return null;
}

/** Stops the list around `target` from scrolling under a finger that goes sideways. Returns how to let it go again. */
export function freezeScroll(target: Element, root: Element | null = null): () => void {
  for (let s = target as HTMLElement | null; s && s !== root; s = s.parentElement) {
    if (s.scrollHeight <= s.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(s).overflowY)) continue;
    const list = s;
    list.style.overflowY = "hidden";
    return () => void (list.style.overflowY = "");
  }
  return () => undefined;
}
