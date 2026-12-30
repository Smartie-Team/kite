import { expect, type Page } from "@playwright/test";

/**
 * Waits until sound from someone else reaches the call. Chrome's made-up microphone beeps once a second. `newPage` mutes every
 * element so the tests stay quiet, which is why this can't look at `muted`.
 */
export async function hearsSomeone(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(async () => {
    const playing = [...document.querySelectorAll<HTMLMediaElement>("audio, video")].filter((el) => !el.paused && el.volume > 0 && el.srcObject instanceof MediaStream && el.srcObject.getAudioTracks().length);
    const ctx = new AudioContext();
    try {
      const meters = playing.map((el) => {
        const meter = ctx.createAnalyser();
        ctx.createMediaStreamSource(el.srcObject as MediaStream).connect(meter);
        return meter;
      });
      const wave = new Float32Array(2048);
      let loudest = 0;
      for (const end = Date.now() + 2500; Date.now() < end && loudest < 0.01; await new Promise((r) => setTimeout(r, 30)))
        for (const meter of meters) (meter.getFloatTimeDomainData(wave), (loudest = Math.max(loudest, ...wave.map(Math.abs))));
      return loudest;
    } finally {
      await ctx.close();
    }
  }), { message: "sound from the other side", timeout: 30_000 }).toBeGreaterThan(0.01);
}
