/** Moves the layout with the iOS keyboard. */

let height = 0;
/** How far a finger has pulled the keyboard down. */
let pulled = 0;
let running: Animation[] = [];
const listeners = new Set<() => void>();
/** For layouts that follow the keyboard in code. */
export const onKeyboard = (run: () => void) => (listeners.add(run), () => void listeners.delete(run));
export const keyboardOpen = () => height > 0;

/** Publishes the keyboard height as --kb, for layouts to make room. */
export function setKeyboard(h: number): void {
  height = h;
  const root = document.documentElement;
  root.style.setProperty("--kb", `${h}px`);
  root.toggleAttribute("data-kb", h > 0);
  listeners.forEach((run) => run());
  if (h) keepInView();
}

/** Nobody should type into a field they can't see. Chats have theirs right above the keyboard already. */
function keepInView(): void {
  const field = document.activeElement;
  if (!field?.matches("input, textarea") || field.closest(".chat-footer, .sheet-foot")) return;
  requestAnimationFrame(() => field.scrollIntoView({ block: "nearest", behavior: document.documentElement.hasAttribute("data-reduce-motion") ? "auto" : "smooth" }));
}

const openChat = () => [...document.querySelectorAll<HTMLElement>(".screen:not([inert]):not([data-away]) .chat")].at(-1);
const y = (e: Element) => e.getBoundingClientRect().top;
const letGo = () => {
  pulled = 0;
  document.querySelectorAll<HTMLElement>(".chat-footer, .sheet-foot").forEach((e) => (e.style.transform = ""));
};

/** A finger takes the keyboard down. Only the text field goes with it: the messages are already under the same finger. */
export function pullKeyboard(by: number): void {
  if (running.length || !height) return;
  const foot = document.querySelector<HTMLElement>(".sheet-foot") ?? openChat()?.querySelector<HTMLElement>(".chat-footer");
  if (!foot) return;
  const edge = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sab")) || 0;
  pulled = Math.max(0, Math.min(by, height - edge));
  foot.style.transform = pulled ? `translateY(${pulled}px)` : "";
}

/**
 * Slides the open chat along with the keyboard, on the same curve, from wherever it is on screen now. Only transforms
 * move, so nothing is laid out again on the way. The layout changes once: after growing and before shrinking.
 */
export function slideKeyboard(h: number): void {
  const chat = openChat();
  const footer = chat?.querySelector<HTMLElement>(".chat-footer");
  const composer = footer?.firstElementChild;
  const wrap = chat?.querySelector<HTMLElement>(".timeline-wrap");
  const list = wrap?.querySelector<HTMLElement>(".timeline");
  const growing = h > height;
  const stop = () => {
    running.forEach((a) => a.cancel());
    running = [];
    letGo();
  };
  if (!composer || !wrap || !list || document.documentElement.hasAttribute("data-reduce-motion") || (growing && !footer!.contains(document.activeElement))) {
    stop();
    return setKeyboard(h);
  }
  // Each of these moves on its own: the text field, the messages, and the dates and photos that stick to the edges of
  // the list. Moving only the first two makes the others jump once at the end. Telegram had the same
  // (KeyboardInsetAttachmentTests.swift).
  const content = list.firstElementChild ?? list;
  const sticky = [...list.querySelectorAll<HTMLElement>(".date-chip, .group-avatar")];
  const places = () => ({ foot: y(composer), list: y(content), sticky: sticky.map(y) });
  const byFinger = pulled > 0;
  const previous = height;
  const seen = places();
  stop();
  const before = places();
  setKeyboard(h);
  // The finger has already moved the messages. The room it took from the keyboard mustn't move them again.
  if (byFinger && list.scrollTop) list.scrollTop = Math.min(0, list.scrollTop + (y(composer) - before.foot));
  const after = places();
  if (growing) setKeyboard(previous);
  const base = growing ? before : after;
  const timing: KeyframeAnimationOptions = { duration: 250, easing: "cubic-bezier(0.38, 0.7, 0.125, 1)", fill: "forwards" };
  const mine: Animation[] = [];
  const move = (e: Element, from: number, to: number) => {
    if (Math.abs(from) > 0.5 || Math.abs(to) > 0.5) mine.push(e.animate({ transform: [`translateY(${from}px)`, `translateY(${to}px)`] }, timing));
  };
  const [from, to] = [seen.list - base.list, after.list - base.list];
  move(footer!, seen.foot - base.foot, after.foot - base.foot);
  move(wrap, from, to);
  sticky.forEach((e, i) => move(e, seen.sticky[i]! - base.sticky[i]! - from, after.sticky[i]! - base.sticky[i]! - to));
  if (!mine.length) return setKeyboard(h);
  running = mine;
  void Promise.all(mine.map((a) => a.finished)).then(() => {
    if (running !== mine) return;
    setKeyboard(h);
    stop();
  }, () => undefined); // Stopped by a newer change, which takes over.
}
