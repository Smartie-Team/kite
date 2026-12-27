import { useEffect, useRef, useState } from "react";
import { useCall } from "@/matrix/calls";
import { useGroupCall } from "@/matrix/groupCall";
import { cameraAllowed } from "@/platform/photos";

/** A second user of the camera would take the picture away from a call. */
const inCall = () => !!useCall.getState().call || useGroupCall.getState().status !== "idle";

/**
 * What the camera sees, in the first cell of the photos, as in Telegram. It only runs while the cell is there and the app
 * is in front, and never asks: before someone has allowed the camera, the cell has just its icon.
 */
export function LiveCamera() {
  const video = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let run = 0;
    const stop = () => {
      run++;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      setOn(false);
    };
    const start = async () => {
      const mine = ++run;
      if (document.hidden || inCall() || !navigator.mediaDevices?.getUserMedia || !(await cameraAllowed()) || mine !== run) return;
      // The cell is small, and a small picture costs less power.
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 640 }, height: { ideal: 480 } } });
      if (mine !== run || !video.current) return s.getTracks().forEach((t) => t.stop());
      stream = s;
      video.current.srcObject = s;
      await video.current.play();
      if (mine === run) setOn(true);
    };
    // Without a picture there's no reason to keep the camera on.
    const go = () => void start().catch((e: unknown) => (stop(), console.warn("No picture from the camera", e)));
    const look = () => (stop(), go());
    go();
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      stop();
    };
  }, []);
  return <video ref={video} className="pick-live" data-on={on || undefined} muted playsInline aria-hidden />;
}
