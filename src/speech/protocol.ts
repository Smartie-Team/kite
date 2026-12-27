export interface Word {
  text: string;
  /** Seconds. */
  start: number;
  end: number;
  /** Belongs right after the previous word, without a space. */
  join?: boolean;
}
export const wordsToText = (words: Word[]) => words.map((w, i) => (i && !w.join ? " " : "") + w.text).join("").trim();

/** A model that isn't on this device yet. "base" stands for the shared files, before the language is known. */
export type Needs = { model: string; lang: string | null };

export type Request =
  | { type: "installed"; id: number }
  | { type: "download"; id: number; model: string }
  | { type: "remove"; id: number; model: string }
  | { type: "transcribe"; id: number; pcm: Float32Array; title: string; own: string[] }
  /** Live speech. `lang` fixes the language, `hint` is only where to start. */
  | { type: "live"; id: number; lang: string | null; hint: string | null; title: string; own: string[] }
  | { type: "push"; id: number; pcm: Float32Array }
  | { type: "language"; id: number; lang: string | null }
  | { type: "retry"; id: number }
  | { type: "finish"; id: number }
  | { type: "cancel"; id: number };

export type Reply =
  | { type: "done"; id: number; value: unknown }
  | { type: "error"; id: number; message: string; needs?: Needs }
  | { type: "progress"; model: string; value: number }
  | { type: "text"; id: number; words: Word[]; draft: Word[]; lang: string }
  | { type: "needs"; id: number; needs: Needs };
