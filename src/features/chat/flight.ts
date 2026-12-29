/**
 * How messages arrive. A sent text rises out of the input field into its place while the chat above moves up with it.
 * The length and the curve are Telegram's, from ChatMessageTransitionNode.swift in Telegram for iOS.
 */
import { fitEdges, floorOf } from "./edges";
import { getSettings } from "@/settings";

const TIMING: KeyframeAnimationOptions = { duration: 300, easing: "cubic-bezier(0.19919, 0.01064, 0.27921, 0.91025)" };

let ready: { chat: Element; left: number; bottom: number; floor: number; at: number } | null = null;

/** Called right before a text is sent, while it's still in the field. */
export function takeOff(field: HTMLElement | null): void {
  const chat = field?.closest(".chat");
  const list = chat?.querySelector(".timeline");
  if (!field || !chat || !list) return;
  const floor = floorOf(list);
  const r = field.getBoundingClientRect();
  ready = { chat, left: r.left, bottom: r.bottom, floor, at: performance.now() };
}

export interface Tail { el: HTMLElement | null; y: number }
/** How far the end of `el` is from the end of the list. Reads the layout only, so motion doesn't disturb it. */
function fromEnd(el: HTMLElement, inner: HTMLElement): number {
  let top = 0;
  for (let e: HTMLElement | null = el; e && e !== inner; e = e.offsetParent as HTMLElement | null) top += e.offsetTop;
  return inner.offsetHeight - top - el.offsetHeight;
}
export function tailOf(inner: HTMLElement): Tail {
  const el = [...inner.querySelectorAll<HTMLElement>(".message-slot, .upload-row, .service")].at(-1) ?? null;
  return { el, y: el ? fromEnd(el, inner) : 0 };
}

const moving = new WeakMap<HTMLElement, () => void>();
/** Moves the list from where it was to where it is now that something was added at the end. `scrolled`: how far it just went to the end. */
export function arrive(inner: HTMLElement, before: Tail, now: Tail, scrolled = 0): void {
  const flight = ready && performance.now() - ready.at < 1500 && ready.chat.contains(inner) ? ready : null;
  if (!before.el || !now.el || getSettings().reduceMotion || document.hidden) return void (flight && (ready = null));
  moving.get(inner)?.();
  fitEdges(inner.closest(".chat"));
  const floor = floorOf(inner.closest<HTMLElement>(".timeline")!);
  // The field gets shorter after sending, so the list may have come down as well.
  const shift = scrolled + fromEnd(before.el, inner) - before.y - (flight ? floor - flight.floor : 0);
  const message = now.el.querySelector<HTMLElement>(".message");
  const own = message?.classList.contains("own");
  const flies = flight && own && message && message.offsetHeight < inner.closest(".timeline")!.clientHeight * 0.6;
  if (flight && own) ready = null;
  const running: Animation[] = [];
  let ghost: HTMLElement | null = null;
  if (flies) {
    const bubble = message.querySelector<HTMLElement>(".bubble") ?? message;
    const [m, b, c] = [message, bubble, flight.chat].map((e) => e.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect];
    ghost = document.createElement("div");
    ghost.className = "flight";
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    Object.assign(ghost.style, { left: `${m.left - c.left}px`, top: `${m.top - c.top}px`, width: `${m.width}px` });
    const group = ghost.appendChild(document.createElement("div"));
    group.className = "group own";
    const copy = group.appendChild(document.createElement("div")).appendChild(message.cloneNode(true) as HTMLElement);
    copy.parentElement!.className = "group-items";
    copy.querySelectorAll("[data-id]").forEach((e) => e.removeAttribute("data-id"));
    copy.removeAttribute("data-id");
    flight.chat.append(ghost);
    running.push(ghost.animate({ transform: [`translate(${flight.left - b.left - 10}px, ${flight.bottom - b.bottom}px)`, "none"] }, TIMING));
    const skin = copy.querySelector<HTMLElement>(".bubble");
    if (skin) running.push(skin.animate({ backgroundColor: ["transparent", getComputedStyle(bubble).backgroundColor], boxShadow: ["none", "none"] }, { ...TIMING, easing: "ease-out" }));
    running.push(message.animate({ opacity: [0, 0] }, TIMING));
  } else if (message && !own) running.push(message.animate({ opacity: [0, 1] }, { duration: 200, easing: "ease-out" }));
  if (Math.abs(shift) > 1) running.push(inner.animate({ transform: [`translateY(${shift}px)`, "none"] }, TIMING));
  const stop = () => {
    clearTimeout(timer);
    running.forEach((a) => a.cancel());
    ghost?.remove();
    moving.delete(inner);
  };
  const timer = setTimeout(stop, 310);
  moving.set(inner, stop);
}
