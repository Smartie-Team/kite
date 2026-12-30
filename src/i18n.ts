/**
 * The words on the screen. The source has them in English, as tr`Delete ${name}?`, and src/uk.ts has the Ukrainian ones under
 * the same words with numbers for what changes: "Delete {0}?". What's missing there shows in English.
 *
 * On an iPhone the language is set for Kite in the iPhone's settings, so notifications speak it too. Elsewhere it's a setting.
 * It's read once, when Kite starts.
 */
import { MANY, UK } from "./uk";

export type Language = "en" | "uk";
export const LANGUAGES: Record<Language, string> = { en: "English", uk: "Українська" };
const CHOSEN = "kite.language";

/** The first language someone reads that Kite has. */
export const pick = (chosen: string | null, reads: readonly string[]): Language => {
  if (chosen && chosen in LANGUAGES) return chosen as Language;
  return (reads.map((l) => l.slice(0, 2).toLowerCase()).find((l) => l in LANGUAGES) as Language | undefined) ?? "en";
};
// The speech worker says things as well, and has neither of these.
const inPage = typeof document !== "undefined" && typeof localStorage !== "undefined";
export const chosenLanguage = (): Language | null => {
  const l = inPage ? localStorage.getItem(CHOSEN) : null;
  return l && l in LANGUAGES ? (l as Language) : null;
};
declare global {
  interface Window {
    /** From the iPhone app: the language iOS runs it in. */
    kiteLanguage?: string;
  }
}
export const language: Language = pick(chosenLanguage(), inPage && window.kiteLanguage ? [window.kiteLanguage] : navigator.languages);
/** Shows once Kite has started again. */
export function setLanguage(l: Language | null): void {
  if (l) localStorage.setItem(CHOSEN, l);
  else localStorage.removeItem(CHOSEN);
}
/** For dates and numbers: with the habits of someone's region if they read this language there. */
export const locale: string | undefined = navigator.language.toLowerCase().startsWith(language) ? undefined : language;
if (inPage) document.documentElement.lang = language;

const fill = (text: string, values: readonly unknown[]) => text.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)] ?? ""));
/** "Read#seen" and "Read" are the same word in English, but not everywhere. What follows the # says which one is meant. */
const plain = (text: string) => text.replace(/#[a-z]+$/, "");

/** For words that are put together: translate(`Leave ${noun}`) looks up "Leave channel". */
export function translate(key: string, values: readonly unknown[] = [], to: Language = language): string {
  return fill((to === "uk" && UK[key]) || plain(key), values);
}
const keyOf = (parts: readonly string[]) => parts.reduce((all, p, i) => `${all}{${i - 1}}${p}`);
export const tr = (parts: TemplateStringsArray, ...values: unknown[]): string => translate(keyOf(parts), values);
/** The sentence with its numbers still in it. */
export const template = (parts: readonly string[], to: Language = language): string => (to === "uk" && UK[keyOf(parts)]) || plain(keyOf(parts));

const rules = new Intl.PluralRules("uk");
const FORMS: Partial<Record<Intl.LDMLPluralRule, number>> = { one: 0, few: 1 };
/** "1 message", "3 messages", «1 повідомлення», «5 повідомлень» */
export function plural(n: number, one: string, many = `${one}s`, to: Language = language): string {
  const forms = to === "uk" ? MANY[one] : undefined;
  return `${n.toLocaleString(locale)} ${forms ? forms[FORMS[rules.select(n)] ?? 2] : n === 1 ? one : many}`;
}
