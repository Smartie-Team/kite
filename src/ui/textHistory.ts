/** Steps to go back and forth in a text. Letters typed without a pause count as one step. */
export class TextHistory {
  private past: string[] = [];
  private future: string[] = [];
  private at = 0;
  constructor(private now: string) {}
  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }
  /** Call with every new text. Texts that came from here are no news. */
  note(text: string, time: number): void {
    if (text === this.now) return;
    if (!this.past.length || time - this.at > 700) this.past.push(this.now);
    if (this.past.length > 200) this.past.shift();
    this.future = [];
    this.now = text;
    this.at = time;
  }
  undo(): string { return this.step(this.past, this.future); }
  redo(): string { return this.step(this.future, this.past); }
  private step(from: string[], to: string[]): string {
    const next = from.pop();
    if (next === undefined) return this.now;
    to.push(this.now);
    this.at = 0;
    return (this.now = next);
  }
}
/** Where a change ends, for the cursor. */
export function changeEnd(before: string, after: string): number {
  let tail = 0;
  while (tail < Math.min(before.length, after.length) && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  return after.length - tail;
}
