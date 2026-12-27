import { useEffect } from "react";
import { useChats } from "./matrix/rooms";
import { useClientStore } from "./matrix/client";
import { useLock, useLocked } from "./settings";
import { openModal, useUi, type Tab } from "./ui/store";
import { createElement } from "react";
import { NewChatDialog } from "./features/compose/NewChat";
import { ShortcutsDialog } from "./features/settings/Shortcuts";

export { useLocked };
// Dialogs draw above the lock screen, so one left open would keep showing its contents.
useLocked.subscribe((s, prev) => {
  if (s.locked && !prev.locked) useUi.setState({ modal: null, menu: null });
});

function step(delta: number): void {
  const { order, chats } = useChats.getState();
  const list = order.filter((id) => !chats.get(id)?.archived);
  const i = list.indexOf(useUi.getState().roomId ?? "");
  const next = list[i < 0 ? 0 : i + delta];
  if (next) useUi.getState().openRoom(next);
}
const tab = (t: Tab) => useUi.setState({ tab: t, settingsPage: null });

/** Shared by keyboard shortcuts and the Mac menu bar. */
export function runCommand(cmd: string): void {
  if (useClientStore.getState().phase !== "ready" || useLocked.getState().locked) return;
  switch (cmd) {
    case "new-chat": return openModal(createElement(NewChatDialog));
    case "settings": return tab("settings");
    case "chats": return tab("chats");
    case "contacts": return tab("contacts");
    case "calls": return tab("calls");
    case "threads": return tab("threads");
    case "search":
      tab("chats");
      return void setTimeout(() => window.dispatchEvent(new Event("kite:focus-search")));
    case "search-chat": return void window.dispatchEvent(new Event("kite:search-chat"));
    case "next-chat": return step(1);
    case "previous-chat": return step(-1);
    case "info": {
      const { roomId, info, closeInfo, pushInfo } = useUi.getState();
      return info.length ? closeInfo() : void (roomId && pushInfo({ type: "chat", roomId }));
    }
    case "lock": return void (useLock.getState().hash && useLocked.setState({ locked: true }));
    case "shortcuts": return openModal(createElement(ShortcutsDialog));
  }
}

export function useShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      const cmd =
        mod && key === "k" ? "search"
        : mod && key === "n" && !e.shiftKey ? "new-chat"
        : mod && key === "," ? "settings"
        : mod && key === "i" && e.shiftKey ? "info"
        : mod && key === "l" ? "lock"
        : mod && key === "/" ? "shortcuts"
        : e.altKey && e.key === "ArrowDown" ? "next-chat"
        : e.altKey && e.key === "ArrowUp" ? "previous-chat"
        : null;
      if (!cmd) return;
      e.preventDefault();
      runCommand(cmd);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Locks after the app has been in the background for the chosen time. */
export function useAutoLock(): void {
  useEffect(() => {
    let hiddenAt = 0;
    const onChange = () => {
      const { hash, autoLockMinutes } = useLock.getState();
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (hash && hiddenAt && Date.now() - hiddenAt >= autoLockMinutes * 60_000) useLocked.setState({ locked: true });
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
}
