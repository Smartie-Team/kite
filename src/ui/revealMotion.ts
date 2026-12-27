/**
 * How a row and the buttons behind it move while it's swiped. Distances count from the closed row, whichever side it opens to.
 * Ported from ItemListRevealMotion.swift in Telegram for iOS (GNU GPL v2 or later, https://github.com/TelegramMessenger/Telegram-iOS),
 * without its removal of rows.
 */
import { carriedVelocity, Spring } from "./spring";

export interface RevealSize { width: number; button: number; count: number }
const SPACING = 10;
const EDGE = 10;

export class RevealMotion {
  state: "closed" | "dragging" | "settling" | "open" = "closed";
  armed = false;
  readonly body = new Spring();
  /** How much the row looks lifted off the list. */
  readonly surface = new Spring(0, 0.66, 0.95);
  readonly expansion = new Spring();
  readonly scales: Spring[];
  readonly opacities: Spring[];
  private initial = 0;
  private adjustment = 0;
  /** The spring, not the finger, moves the row. Stays that way for the rest of a touch once it has taken over. */
  private springy = false;

  constructor(readonly size: RevealSize) {
    this.scales = Array.from({ length: size.count }, () => new Spring(0, 0.5, 0.7));
    this.opacities = Array.from({ length: size.count }, () => new Spring());
  }

  get openDistance(): number {
    const { count, button } = this.size;
    return count ? 2 * EDGE + count * button + (count - 1) * SPACING : 0;
  }
  /** From here on letting go runs the outermost button. */
  get confirmDistance(): number {
    return Math.min(this.size.width, Math.max(this.openDistance + 20, this.size.width * 0.525));
  }
  /** Where the row jumps to when it gets there, so nobody has to look at the button to know. */
  get armedDistance(): number {
    return Math.max(this.confirmDistance, this.size.width * 0.75);
  }
  get atRest(): boolean {
    return [this.body, this.surface, this.expansion, ...this.scales, ...this.opacities].every((s) => s.atRest);
  }

  private resisted(d: number, inverse = false): number {
    const p = inverse ? 1 / 0.7 : 0.7;
    if (d < 0) return -((-d) ** p);
    return d > this.confirmDistance ? this.confirmDistance + (d - this.confirmDistance) ** p : d;
  }

  /** Where each button is: `center` from the outer edge, the first one outermost. */
  buttons(reveal = this.body.value, expansion = this.expansion.value): { center: number; width: number; scale: number; opacity: number }[] {
    const { button, count } = this.size;
    const distance = Math.max(0, reveal);
    const merged = Math.min(1, Math.max(0, expansion));
    return Array.from({ length: count }, (_, i) => {
      const outside = EDGE + i * (button + SPACING);
      const end = outside + button + EDGE;
      const start = end - button + 2 * SPACING;
      let scale = Math.min(1, Math.max(0, (distance - start) / Math.max(1, end - start)));
      let opacity = scale;
      let width = button;
      let center = outside + width / 2;
      const past = distance - this.openDistance;
      if (i === 0) {
        const stretched = width + Math.max(0, past);
        width = stretched + (Math.max(width, distance - 2 * EDGE) - stretched) * merged;
        center = EDGE + width / 2;
        if (past > 0.001) scale = opacity = 1;
      } else if (past > 0.001) {
        center += past;
        scale = 1 - merged;
        opacity = (1 - Math.min(1, distance / Math.max(1, this.confirmDistance)) * 0.7) * (1 - merged);
      }
      return { center, width, scale, opacity };
    });
  }

  begin(): void {
    const settling = this.state === "settling" && (Math.abs(this.body.value - this.body.target) > 0.5 || Math.abs(this.body.velocity) > 5);
    this.springy = settling;
    // The jump at the threshold wasn't the finger's doing, so catching the row mid-way doesn't count it.
    const jump = this.armedDistance - this.confirmDistance;
    this.initial = this.resisted(this.body.value - jump * this.expansion.value, true);
    this.adjustment = settling ? this.resisted(this.body.target - jump * this.expansion.target, true) - this.initial : 0;
    this.armed = false;
    this.state = "dragging";
    this.surface.target = 1;
  }

  /** `travel` is how far the finger has gone in the opening direction. */
  change(travel: number): void {
    if (this.state !== "dragging") return;
    const wanted = this.initial + travel + this.adjustment;
    this.armed = wanted >= this.confirmDistance;
    if (this.armed) this.springy = true;
    const target = this.resisted(wanted) + (this.armed ? this.armedDistance - this.confirmDistance : 0);
    if (this.springy) this.body.target = target;
    else this.body.snap(target);
    this.aim();
  }

  /** Lets go. `velocity` is in pixels per second. Returns whether the outermost button runs. */
  end(travel: number, velocity: number, cancelled = false): boolean {
    if (this.state !== "dragging") return false;
    const commit = !cancelled && this.armed;
    const open = commit || (Math.abs(velocity) > 50 ? velocity > 50 : this.initial + travel + this.adjustment > this.openDistance / 2);
    this.settle(open && !cancelled, velocity);
    return commit;
  }

  settle(open: boolean, velocity = this.body.velocity): void {
    this.state = "settling";
    this.armed = this.springy = false;
    this.body.target = open ? this.openDistance : 0;
    this.body.velocity = carriedVelocity(velocity, this.body.value, this.body.target);
    this.surface.target = open ? 1 : 0;
    this.aim();
  }

  private aim(): void {
    this.expansion.target = this.armed ? 1 : 0;
    this.buttons(this.body.target, this.expansion.target).forEach((b, i) => {
      this.scales[i]!.target = b.scale;
      this.opacities[i]!.target = b.opacity;
      this.opacities[i]!.response = this.state === "dragging" ? 0.25 : 0.5;
    });
  }

  advance(dt: number): void {
    if (this.state !== "dragging" || this.springy) this.body.advance(dt);
    this.aim();
    for (const s of [this.surface, this.expansion, ...this.scales, ...this.opacities]) s.advance(dt);
    if (this.state === "settling" && this.atRest) this.state = this.body.target > 0 ? "open" : "closed";
  }

  /** Straight to the end, for people who turned animations off. */
  finish(): void {
    for (const s of [this.body, this.surface, this.expansion, ...this.scales, ...this.opacities]) s.snap(s.target);
    if (this.state === "settling") this.state = this.body.target > 0 ? "open" : "closed";
  }
}
