/**
 * Goes to a chat that may have to be made or joined first. Someone who taps sees at once that it's on its way, can't start
 * it twice, and can't write into the chat they were leaving.
 */
import { tr } from "@/i18n";
import { EventType } from "matrix-js-sdk";
import { useEffect } from "react";
import { create } from "zustand";
import { Spinner } from "@/ui/kit";
import { getClient } from "@/matrix/client";
import { joinByAddress } from "@/matrix/rooms";
import { attempt, closeModal } from "@/ui/store";
import { openChat } from "./navigate";

const useOpening = create<{ id: number; label: string | null }>(() => ({ id: 0, label: null }));
/** Chats that exist open within a frame or two. A sign for those would only flicker. */
const PATIENCE_MS = 120;

export function enter(find: () => Promise<string>, o: { label?: string; space?: boolean; done?: () => void; open?: (roomId: string) => unknown } = {}): void {
  if (useOpening.getState().label) return;
  const id = useOpening.getState().id + 1;
  useOpening.setState({ id, label: null });
  const current = () => useOpening.getState().id === id;
  const timer = setTimeout(() => {
    if (!current()) return;
    useOpening.setState({ label: o.label ?? tr`Opening…` });
    // Typing would go into the chat that's still open underneath.
    (document.activeElement as HTMLElement | null)?.blur();
  }, PATIENCE_MS);
  attempt(async () => {
    try {
      const roomId = await find();
      if (!current()) return;
      closeModal();
      o.done?.();
      if (o.open) await o.open(roomId);
      else openChat(roomId, { space: o.space });
    } finally {
      clearTimeout(timer);
      if (current()) useOpening.setState({ label: null });
    }
  });
}

/** Goes on to the room that replaced this one. */
export function followUpgrade(roomId: string): void {
  const ev = getClient().getRoom(roomId)?.currentState.getStateEvents(EventType.RoomTombstone, "");
  const next = ev?.getContent().replacement_room as string | undefined;
  if (!next) return;
  const via = ev?.getSender()?.split(":").slice(1).join(":");
  enter(() => joinByAddress(next, via ? [via] : []));
}

/** Tapping it stops the waiting. The chat still turns up in the list. */
export function Opening() {
  const { id, label } = useOpening();
  const stop = () => useOpening.setState({ id: id + 1, label: null });
  useEffect(() => {
    if (!label) return;
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      e.preventDefault();
      if (e.key === "Escape") stop();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [id, label]);
  return label ? <div className="opening" onClick={stop}><div role="status"><Spinner size={26} /><span>{label}</span></div></div> : null;
}
