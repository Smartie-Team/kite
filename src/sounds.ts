import { platform, systemSound } from "./platform";

/** Small synthesised sounds, so there are no audio files to load or license. */
let ctx: AudioContext | null = null;
const audio = () => (ctx ??= new AudioContext());

function tone(freq: number, at: number, dur: number, gain = 0.12, type: OscillatorType = "sine"): void {
  const c = audio();
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  g.gain.setValueAtTime(0, c.currentTime + at);
  g.gain.linearRampToValueAtTime(gain, c.currentTime + at + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + at + dur);
  osc.connect(g).connect(c.destination);
  osc.start(c.currentTime + at);
  osc.stop(c.currentTime + at + dur + 0.02);
}

export function playNotification(): void {
  // The iPhone has a player for short sounds that leaves music alone and keeps to the silent switch. Telegram uses it as well.
  if (platform === "ios") return systemSound("message");
  tone(880, 0, 0.18);
  tone(1318.5, 0.09, 0.28);
}
export function playSent(): void {
  tone(660, 0, 0.09, 0.05);
}

/** Repeats until the returned function is called. */
export function startRinging(kind: "incoming" | "outgoing"): () => void {
  const ring = () => {
    if (kind === "outgoing") return tone(425, 0, 1.1, 0.06);
    [659.3, 784, 987.8, 784].forEach((f, i) => tone(f, i * 0.16, 0.3, 0.12, "triangle"));
  };
  ring();
  const timer = setInterval(ring, kind === "incoming" ? 2000 : 4000);
  return () => clearInterval(timer);
}
export function playCallEnd(): void {
  [480, 400].forEach((f, i) => tone(f, i * 0.18, 0.2, 0.08));
}
