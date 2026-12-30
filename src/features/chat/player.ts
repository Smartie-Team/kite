import { tr } from "@/i18n";
import type { MatrixEvent } from "matrix-js-sdk";
import { create } from "zustand";
import { isVoice } from "@/matrix/events";
import { downloadBlob, sourceOf } from "@/matrix/media";
import { getClient } from "@/matrix/client";
import { takeSound } from "@/audioSession";
import { toast } from "@/ui/store";

interface PlayerState {
  event: MatrixEvent | null;
  title: string;
  playing: boolean;
  loading: boolean;
  /** Seconds. */
  position: number;
  duration: number;
  rate: number;
}
export const usePlayer = create<PlayerState>(() => ({ event: null, title: "", playing: false, loading: false, position: 0, duration: 0, rate: 1 }));

const audio = new Audio();
let giveBack = () => undefined as void;
const play = () => (giveBack(), (giveBack = takeSound()), audio.play());
let url: string | null = null;
audio.addEventListener("timeupdate", () => usePlayer.setState({ position: audio.currentTime }));
audio.addEventListener("play", () => usePlayer.setState({ playing: true }));
audio.addEventListener("pause", () => (giveBack(), usePlayer.setState({ playing: false })));
audio.addEventListener("ended", () => {
  const { event } = usePlayer.getState();
  const next = event && isVoice(event.getContent()) ? nextVoice(event) : null;
  if (next) void playAudio(next);
  else stopAudio();
});

/** Telegram plays consecutive voice messages back to back. */
function nextVoice(ev: MatrixEvent): MatrixEvent | null {
  const events = getClient().getRoom(ev.getRoomId())?.getLiveTimeline().getEvents() ?? [];
  const i = events.findIndex((e) => e.getId() === ev.getId());
  return i < 0 ? null : (events.slice(i + 1).find((e) => e.getType() === "m.room.message" && isVoice(e.getContent())) ?? null);
}

export async function playAudio(ev: MatrixEvent): Promise<void> {
  const state = usePlayer.getState();
  if (state.event?.getId() === ev.getId()) {
    if (audio.paused) await play();
    else audio.pause();
    return;
  }
  const content = ev.getContent();
  const source = sourceOf(content);
  if (!source) return;
  audio.pause();
  const sender = getClient().getRoom(ev.getRoomId())?.getMember(ev.getSender() ?? "")?.rawDisplayName ?? "";
  usePlayer.setState({
    event: ev,
    title: isVoice(content) ? sender : String(content.filename ?? content.body ?? tr`Audio`),
    loading: true,
    position: 0,
    duration: ((content.info as { duration?: number } | undefined)?.duration ?? 0) / 1000,
  });
  try {
    const blob = await downloadBlob(source, { mimetype: (content.info as { mimetype?: string } | undefined)?.mimetype });
    if (usePlayer.getState().event !== ev) return;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(blob);
    audio.src = url;
    audio.playbackRate = usePlayer.getState().rate;
    await play();
    usePlayer.setState({ loading: false });
  } catch (e) {
    if (usePlayer.getState().event !== ev) return;
    stopAudio();
    toast((e as Error).name === "NotSupportedError" ? tr`This audio format can't be played here. Save it to open elsewhere.` : tr`Couldn't play this audio`);
  }
}
export function seekAudio(fraction: number): void {
  const d = usePlayer.getState().duration;
  if (d) audio.currentTime = Math.max(0, Math.min(1, fraction)) * d;
}
export function cycleRate(): void {
  const rate = { 1: 1.5, 1.5: 2, 2: 1 }[usePlayer.getState().rate] ?? 1;
  audio.playbackRate = rate;
  usePlayer.setState({ rate });
}
export function stopAudio(): void {
  audio.pause();
  giveBack();
  audio.removeAttribute("src");
  usePlayer.setState({ event: null, playing: false, loading: false, position: 0 });
}
