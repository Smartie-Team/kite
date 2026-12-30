/**
 * Japanese, Chinese and Korean are typed in two steps: letters first, then Enter picks the word and Escape takes the letters
 * back. Those keys belong to the keyboard, not to Kite. Safari's engine tells them apart only by their number, 229.
 */
const KEYS = new Set(["Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
export const isComposing = (e: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean => e.isComposing || e.keyCode === 229;

/** Keeps them away from everything that listens for keys. Has to be called before anything else listens. */
export function leaveComposingAlone(): void {
  window.addEventListener("keydown", (e) => KEYS.has(e.key) && isComposing(e) && e.stopImmediatePropagation(), true);
}
