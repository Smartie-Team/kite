/**
 * A spring that can be aimed somewhere else, or given a push, at any moment without a jump.
 * Ported from ItemListRevealSpring in Telegram for iOS (GNU GPL v2 or later, https://github.com/TelegramMessenger/Telegram-iOS).
 */
export class Spring {
  velocity = 0;
  constructor(public value = 0, public response = 0.5, public damping = 1, public target = value) {}
  get atRest(): boolean {
    return Math.abs(this.value - this.target) < 0.001 && Math.abs(this.velocity) < 0.01;
  }
  snap(to: number): void {
    this.value = this.target = to;
    this.velocity = 0;
  }
  /** Moves on by `dt` seconds. */
  advance(dt: number): void {
    if (!(dt > 0)) return;
    if (this.atRest) return this.snap(this.target);
    const w = (2 * Math.PI) / Math.max(0.01, this.response);
    const z = this.damping;
    const [y, v] = [this.value - this.target, this.velocity];
    if (z >= 1) {
      const e = Math.exp(-w * dt);
      const k = v + w * y;
      this.value = this.target + (y + k * dt) * e;
      this.velocity = (v - w * k * dt) * e;
    } else {
      const a = w * z;
      const b = w * Math.sqrt(1 - z * z);
      const [e, c, s] = [Math.exp(-a * dt), Math.cos(b * dt), Math.sin(b * dt)];
      this.value = this.target + e * (y * c + ((v + a * y) / b) * s);
      this.velocity = e * (v * c - ((a * v + w * w * y) / b) * s);
    }
  }
}

/** The part of a finger's speed a spring takes over. Speed away from the target is dropped, and a flick can't overshoot wildly. */
export function carriedVelocity(velocity: number, value: number, target: number): number {
  const left = target - value;
  return Math.abs(left) < 1e-6 ? 0 : Math.min(100, Math.max(0, velocity / left)) * left;
}

/** Calls `step` every frame with the seconds since the last one, until it returns false. */
export function animate(step: (dt: number) => boolean): () => void {
  let last = performance.now();
  let frame = requestAnimationFrame(function tick(now) {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    if (step(dt)) frame = requestAnimationFrame(tick);
  });
  return () => cancelAnimationFrame(frame);
}
