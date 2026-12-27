import { KiteNative, platform } from "@/platform";

/** WebKit gives a page 60 frames a second, also on a screen that shows 120. The system isn't bound to that when it plays a movement. */
const FRAME_MS = 17;
let between = false;
if (platform === "ios") void KiteNative.display().then((d) => (between = d.between), () => undefined);

/**
 * Moves something along with a finger or a spring. Where the screen shows more pictures than the page can draw, each step is
 * handed to the system as a short straight movement, and it draws the pictures in between. That puts it up to a frame behind.
 */
export function follow(el: HTMLElement, transform: string): void {
  // The first step puts it where it starts. Sliding there would show it somewhere it never was.
  if (between && el.style.transform) el.style.transition = `transform ${FRAME_MS}ms linear`;
  el.style.transform = transform;
}
/** Call this before the same thing gets moved in any other way, or its next jump would slide. */
export function unfollow(...els: (HTMLElement | null | undefined)[]): void {
  if (between) for (const el of els) if (el) el.style.transition = "";
}
