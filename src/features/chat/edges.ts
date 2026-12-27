import { setFieldHeight } from "@/platform";
import { keyboardOpen, onKeyboard } from "@/platform/keyboard";

/**
 * On iPhones the header and the text field float over the messages. The list gets as much room at its ends as they
 * cover, set on the list itself: a CSS variable would restyle every message each time the text field grows a line.
 */
export function fitEdges(chat: Element | null | undefined): void {
  const list = chat?.querySelector<HTMLElement>(".timeline");
  const top = chat?.querySelector<HTMLElement>(".chat-top");
  const foot = chat?.querySelector<HTMLElement>(".chat-footer");
  // Writing on the whole screen covers the chat. It stays as it was underneath.
  if (!list || !top || !foot || foot.querySelector("[data-full]")) return;
  if (keyboardOpen()) setFieldHeight(foot.firstElementChild?.clientHeight ?? 0);
  const floats = getComputedStyle(top).position === "absolute";
  const [above, below] = floats ? [`${top.offsetHeight}px`, `${foot.offsetHeight}px`] : ["", ""];
  if (list.style.paddingTop === above && list.style.paddingBottom === below) return;
  list.style.paddingTop = list.style.scrollPaddingTop = above;
  list.style.paddingBottom = list.style.scrollPaddingBottom = below;
  const tools = chat!.querySelector<HTMLElement>(".timeline-tools");
  if (tools) tools.style.bottom = below;
}

/** Keeps the ends right while the header or the text field change size. */
export function watchEdges(chat: HTMLElement): () => void {
  const o = new ResizeObserver(() => fitEdges(chat));
  // The keyboard and the edges of the screen only change padding, so watch the whole box and not just its content.
  for (const el of chat.querySelectorAll(":scope > :is(.chat-top, .chat-footer)")) o.observe(el, { box: "border-box" });
  // At once, not a frame later: the keyboard's animation measures the new layout straight away.
  const off = onKeyboard(() => fitEdges(chat));
  return () => (o.disconnect(), off());
}

/** Where the messages end on screen: the top of whatever floats over them. */
export const floorOf = (list: Element): number => list.getBoundingClientRect().bottom - (parseFloat((list as HTMLElement).style.paddingBottom) || 0);
