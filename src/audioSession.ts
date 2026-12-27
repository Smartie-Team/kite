/**
 * Whether Kite may take the sound of the iPhone for itself. Music and videos from other apps should only stop when someone
 * listens to something here, records or calls. Left to itself, WebKit holds on to the sound after the first voice message,
 * and takes it back from the music each time the app is opened. "ambient" plays along with everything else.
 */
import { useEffect } from "react";
import { useCall } from "./matrix/calls";
import { useGroupCall } from "./matrix/groupCall";

let holds = 0;
function apply(): void {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  const type = holds || useCall.getState().call || useGroupCall.getState().status !== "idle" ? "auto" : "ambient";
  if (session && session.type !== type) session.type = type;
}
export function shareSound(): void {
  apply();
  useCall.subscribe(apply);
  useGroupCall.subscribe(apply);
}
/** Call it before the sound or the microphone starts, and what it returns once that's over. */
export function takeSound(): () => void {
  let held = true;
  holds++;
  apply();
  return () => {
    if (!held) return;
    held = false;
    holds--;
    apply();
  };
}
/** Takes the sound for as long as this is true. */
export function useSound(on: boolean): void {
  useEffect(() => (on ? takeSound() : undefined), [on]);
}
