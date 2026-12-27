import { isTouch } from "@/platform";

/**
 * For something that lies under another screen, where no finger can reach it. `inert` goes down to every element, and with
 * a long list of chats that cost a frame or two each time a chat opened or closed. On phones it's enough that screen readers
 * leave it alone. With a keyboard, the Tab key could still get in, so there it stays `inert`.
 */
export const away = (on: boolean) => (isTouch ? { "aria-hidden": on || undefined, "data-away": on || undefined } : { inert: on });
/** Whether something lies under another screen, or is on its way out. */
export const isAway = (el: Element): boolean => !!el.closest("[inert], [data-away]");
