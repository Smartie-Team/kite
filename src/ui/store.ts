import { isCancelled } from "@/cancelled";
import { tr } from "@/i18n";
import type { MatrixEvent } from "matrix-js-sdk";
import type { ReactNode } from "react";
import { create } from "zustand";

export type Tab = "chats" | "threads" | "contacts" | "calls" | "settings";
export type InfoPage =
  | { type: "chat"; roomId: string }
  | { type: "user"; userId: string; roomId?: string }
  | { type: "thread"; roomId: string; threadId: string; /** The message to show, instead of where reading stopped. */ eventId?: string }
  | { type: "threads"; roomId: string }
  | { type: "edit"; roomId: string }
  | { type: "members"; roomId: string }
  | { type: "permissions"; roomId: string }
  | { type: "admins"; roomId: string }
  | { type: "banned"; roomId: string }
  | { type: "log"; roomId: string }
  | { type: "invite"; roomId: string };

export interface Toast {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
}
export interface ViewerItem {
  event: MatrixEvent;
}
export interface MenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  /** Opens these in place of the menu. */
  more?: MenuItem[];
  onSelect: () => void;
}
export interface Menu {
  items: MenuItem[];
  x: number;
  y: number;
  header?: ReactNode;
  /** The button it grew out of, which it covers. */
  from?: DOMRect;
  /** What was held. It rises above the screen while its menu is open. */
  lift?: HTMLElement;
}

interface UiState {
  tab: Tab;
  roomId: string | null;
  /** Message to scroll to when the room opens. */
  focusEventId: string | null;
  focusNonce: number;
  /** The event is only where to scroll, so it isn't pointed out. */
  focusQuiet: boolean;
  info: InfoPage[];
  /** The next screen comes up from below instead of from the side. */
  rising: boolean;
  settingsPage: string | null;
  /** The page that was opened from the list of settings. Going back from it leads to the list, whatever else links to it. */
  settingsRoot: string | null;
  toasts: Toast[];
  viewer: { roomId: string; eventId: string; events: MatrixEvent[] } | null;
  menu: Menu | null;
  modal: ReactNode | null;
  forwarding: MatrixEvent[] | null;
  selection: { roomId: string; ids: Set<string> } | null;
  /** Chats ticked in the chat list, or null when not selecting. */
  pickedChats: Set<string> | null;
  folderId: string;
  setTab(tab: Tab): void;
  openRoom(roomId: string | null, eventId?: string, quiet?: boolean): void;
  pushInfo(page: InfoPage): void;
  popInfo(): void;
  closeInfo(): void;
}

export const useUi = create<UiState>((set) => ({
  tab: "chats",
  roomId: null,
  focusEventId: null,
  focusNonce: 0,
  focusQuiet: false,
  info: [],
  rising: false,
  settingsPage: null,
  settingsRoot: null,
  toasts: [],
  viewer: null,
  menu: null,
  modal: null,
  forwarding: null,
  selection: null,
  pickedChats: null,
  folderId: "all",
  setTab: (tab) => set({ tab }),
  openRoom: (roomId, eventId, quiet = false) =>
    set((s) => ({
      roomId,
      focusEventId: eventId ?? null,
      focusNonce: s.focusNonce + 1,
      focusQuiet: quiet,
      info: s.roomId === roomId ? s.info.filter((p) => p.type === "thread" && !eventId) : [],
      selection: null,
    })),
  pushInfo: (page) => set((s) => ({ info: [...s.info, page] })),
  popInfo: () => set((s) => ({ info: s.info.slice(0, -1) })),
  closeInfo: () => set({ info: [] }),
}));

let toastId = 0;
export function toast(text: string, action?: Toast["action"]): void {
  const id = ++toastId;
  useUi.setState((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, action }] }));
  setTimeout(() => useUi.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), action ? 6000 : 3500);
}
export function errorText(e: unknown): string {
  const data = (e as { data?: { error?: string } } | null)?.data;
  if (data?.error) return data.error;
  return e instanceof Error ? e.message : tr`Something went wrong`;
}
/** Runs an action from a click handler, reporting failure to the user. */
/** Someone who changes their mind makes `run` answer false. That is neither a success nor an error. */
export function attempt(run: () => Promise<unknown>, success?: string): void {
  run().then(
    (done) => success && done !== false && toast(success),
    (e: unknown) => {
      if (isCancelled(e)) return;
      console.error(e);
      toast(errorText(e));
    },
  );
}
export const openModal = (modal: ReactNode) => useUi.setState({ modal });
export const closeModal = () => useUi.setState({ modal: null });
export const openMenu = (items: MenuItem[], at: { x: number; y: number }, header?: ReactNode, lift?: HTMLElement) =>
  useUi.setState({ menu: { items, x: at.x, y: at.y, header, lift } });
/** The menu grows out of its button and covers it. */
export const openMenuFrom = (button: Element, items: MenuItem[]) => {
  const from = button.getBoundingClientRect();
  useUi.setState({ menu: { items, x: from.left, y: from.top - 8, from } });
};
/** Where to put a menu for a click. Keyboard clicks have no position, so use the element's own. */
export function anchorOf(e: { clientX: number; clientY: number; detail: number; currentTarget: EventTarget }): { x: number; y: number } {
  if (e.detail) return { x: e.clientX, y: e.clientY };
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return { x: r.right - 40, y: r.bottom - 4 };
}
export const closeMenu = () => useUi.setState({ menu: null });
