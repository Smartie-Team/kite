/**
 * What the small model on the device is asked, so that it names a thread. Nothing here talks to the model.
 *
 * The wording matters a lot with a model this small. What helped, when it was tried on made-up threads: examples in the language
 * of the thread, showing the first message with two replies, and a fixed form for the answer. In one example a reply leads away
 * from the subject, in the other only the replies say what it is. Without the first, the names were about the last reply.
 * A page of rules, as larger models get, made no difference.
 */
export type NameLang = "uk" | "ru" | "en";
/** Each word is all Cyrillic or all Latin, because the model sometimes slips from one into the other halfway. */
const CYRILLIC = `name ::= w " " w (" " w)? (" " w)? (" " w)?
w ::= c | l
c ::= [А-Яа-яЄєІіЇїҐґЁёЪъЫыЭэ]{1,18} (["'ʼ’-] [А-Яа-яЄєІіЇїҐґЁёЪъЫыЭэ]{1,14})?
l ::= [A-Za-z0-9]{1,16} ([.-] [A-Za-z0-9]{1,16})?`;
const ANY = `name ::= w (" " w)? (" " w)? (" " w)? (" " w)?
w ::= [^ \\n\\t.,:;!?"<>*#()]{1,24}`;

interface Wording {
  ask: string;
  examples: [messages: string[], names: string[]][];
}
const WORDING: Record<NameLang, Wording> = {
  uk: {
    ask: "Ти придумуєш назви для тредів у чаті. Назва каже, про що перше повідомлення: 2–5 слів, іменники, граматично правильною українською, як тема листа. Пиши назви програм і компаній так, як їх пишуть насправді. Не відповідай на запитання. Дай три різні назви, найкращу першою, кожну з нового рядка.",
    examples: [
      [["Коли здаємо звіт за листопад?", "До середи", "Принтер, до речі, знову зламався"], ["Звіт за листопад", "Термін здачі звіту", "Листопадовий звіт"]],
      [["Знову те саме", "Що сталося?", "Застосунок падає, коли відкриваю фото"], ["Збій під час відкриття фото", "Помилка застосунку з фото", "Проблема з відкриттям фото"]],
    ],
  },
  ru: {
    ask: "Ты придумываешь названия для тредов в чате. Название говорит, о чём первое сообщение: 2–5 слов, существительные, грамотным русским, как тема письма. Пиши названия программ и компаний так, как их пишут на самом деле. Не отвечай на вопрос. Дай три разных названия, лучшее первым, каждое с новой строки.",
    examples: [
      [["Когда сдаём отчёт за ноябрь?", "До среды", "Принтер, кстати, опять сломался"], ["Отчёт за ноябрь", "Срок сдачи отчёта", "Ноябрьский отчёт"]],
      [["Опять то же самое", "Что случилось?", "Приложение падает, когда открываю фото"], ["Сбой при открытии фото", "Ошибка приложения с фото", "Проблема с открытием фото"]],
    ],
  },
  en: {
    ask: "You name threads in a chat. The name says what the first message is about: 2 to 5 words, nouns, like the subject of an email, in the language of the message. Write names of apps and companies the way they are really written. Don't answer the question. Give three different names, the best first, each on a new line.",
    examples: [
      [["When is the November report due?", "By Wednesday", "The printer broke again, by the way"], ["November report", "Report deadline", "November report due date"]],
      [["Same thing again", "What happened?", "The app crashes when I open a photo"], ["Crash when opening photos", "Photo crash in the app", "App crash on photos"]],
    ],
  },
};

const words = (s: string) => s.toLocaleLowerCase().match(/[\p{L}\p{N}'’ʼ-]+/gu) ?? [];
const UK_WORDS = new Set("що як який яка яке які коли де хто це вона вони або чи якщо ні є скільки чому ще вже треба потрібно можна тільки дуже ти ми та й із від".split(" "));
const RU_WORDS = new Set("что как какой какая какое какие какую когда где кто это она они или если нет есть сколько почему уже надо нужно можно только очень ты мы и из от".split(" "));
/** `own` are the person's languages. They settle it when the words could be either. */
export function langOf(text: string, own: readonly string[]): NameLang {
  const cyrillic = text.match(/\p{Script=Cyrillic}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  // Names of programs and commands are in Latin letters in any language.
  if (cyrillic * 2 < latin || !cyrillic) return "en";
  const count = (letters: RegExp, common: Set<string>) => (text.match(letters)?.length ?? 0) + words(text).filter((x) => common.has(x)).length;
  const uk = count(/[іїєґ]/giu, UK_WORDS);
  const ru = count(/[ыэъё]/giu, RU_WORDS);
  if (uk !== ru) return uk > ru ? "uk" : "ru";
  return own.find((l) => /^(uk|ru)\b/i.test(l))?.slice(0, 2).toLowerCase() === "ru" ? "ru" : "uk";
}

const LONGEST = 280;
/** One line without links or anything the model could take for its own markers. */
export function tidy(text: string): string {
  const line = text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/<\/?[a-z_]+>/gi, " ").replace(/[<>|]+/g, " ").replace(/https?:\/\/\S+/g, " ").replace(/[*_`#>▒]+/g, " ").replace(/\s+/g, " ").trim();
  if (line.length <= LONGEST) return line;
  const cut = line.slice(0, LONGEST);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return end > 60 ? cut.slice(0, end + 1) : cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : LONGEST);
}

const LONGEST_REPLY = 90;
/** Only the first sentence of a reply. It's there to make the first message clearer. */
function brief(reply: string): string {
  const one = reply.split(/(?<=[.!?])\s/)[0]!;
  return one.length <= LONGEST_REPLY ? one : `${one.slice(0, Math.max(one.lastIndexOf(" ", LONGEST_REPLY), 40))}…`;
}
/** "Answer in the thread" is for whoever replies, and says nothing about the subject. */
const IN_THREAD = /[,.!?]?\s*(?:відповідай|відповідь|пиши|отвечай|ответь|answer|reply)\s+(?:в|у|in)\s+(?:a |the |this )?(?:треді?|треде|thread)[.!]?/giu;
const lines = (messages: readonly string[]) => messages.map((m) => `— ${m}`).join("\n");

/**
 * A thread about a link says little by itself: "Look", and then what people make of it. The names were about those replies
 * until the model got the title of the page. The idea is from T3 Code, which looks up what a link is about for its names.
 */
export function withTitle(messages: readonly string[], title: string | null): readonly string[] {
  const own = words(tidy(messages[0] ?? ""));
  if (!title || own.length > 4) return messages;
  return [own.length ? `${tidy(messages[0]!).replace(/[\s:,.!-]+$/u, "")}: ${title}` : title, ...messages.slice(1)];
}

export interface NameRequest {
  prompt: string;
  grammar: string;
}
/** `messages` are the words of the thread, oldest first. Null when there are none to go by. */
export function nameRequest(messages: readonly string[], own: readonly string[]): NameRequest | null {
  const said = messages.map(tidy).filter((m) => /\p{L}{2}/u.test(m)).slice(0, 3);
  const [start, ...replies] = said;
  if (!start) return null;
  const lang = langOf(said.join(" "), own);
  const { ask, examples } = WORDING[lang];
  const first = start.replace(IN_THREAD, "").trim();
  const turns = [...examples, [[/\p{L}{2}/u.test(first) ? first : start, ...replies.map(brief)], null] as const];
  return {
    // The format of Gemma 4.
    prompt: `<|turn>system\n${ask}<turn|>\n${turns.map(([m, names]) => `<|turn>user\n${lines(m)}<turn|>\n<|turn>model\n${names ? `${names.join("\n")}<turn|>\n` : ""}`).join("")}`,
    grammar: `root ::= name "\\n" name "\\n" name\n${lang === "en" ? ANY : CYRILLIC}`,
  };
}
/** Enough for three names of five long words. */
export const NAME_TOKENS = 80;

/** Words a name can't end with. The model stops at five words, even in the middle of a phrase. */
const LOOSE_ENDS = new Set("до на в у з із зі за для та і й про від по під при без о об над між через или и к с со из от под the a an of to for on in and or with at by from".split(" "));
const EXAMPLES = new Set(Object.values(WORDING).flatMap((w) => w.examples.flatMap(([, names]) => names.map((n) => n.toLocaleLowerCase()))));
/** Now and then a small model answers with the name from an example. That's right only if the thread is about the same. */
function copied(name: string, said: string): boolean {
  const heard = words(said).filter((w) => w.length > 3).map((w) => w.slice(0, 4));
  return EXAMPLES.has(name.toLocaleLowerCase()) && !words(name).some((w) => w.length > 3 && heard.includes(w.slice(0, 4)));
}
function broken(name: string, said: string): boolean {
  const last = words(name).at(-1);
  if (!last || LOOSE_ENDS.has(last) || /[^\p{L}\p{N}\p{Pd}\s.'’ʼ&+/]/u.test(name)) return true;
  // Two words run together. Latin names, such as "iPhone", are often written like that.
  return name.split(" ").some((w) => /[а-яіїєґё][А-ЯІЇЄҐЁ]/u.test(w) && !said.includes(w));
}

/** What to offer, best first: no repeats, nothing broken off, and nothing that only says the message again. */
export function namesFrom(answer: string, messages: readonly string[], current = ""): string[] {
  const same = (s: string) => s.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const said = messages.join(" ");
  const seen = new Set([same(current), "", ...messages.slice(0, 1).map((m) => (m.split(/\s+/).length > 3 ? same(tidy(m)) : ""))]);
  return answer.split("\n").map((a) => a.trim().replace(/[\s.,:;!?…–—-]+$/u, "")).filter((a) => {
    const key = same(a);
    return !seen.has(key) && !broken(a, said) && !copied(a, said) && !!seen.add(key);
  }).map((a) => a[0]!.toLocaleUpperCase() + a.slice(1));
}
