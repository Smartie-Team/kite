/**
 * Speech models by Telegram (tinyasr, GPL-3.0-or-later), from its official page on Hugging Face. Pinned to one release:
 * the address names the exact version, and each file must match its fingerprint.
 */
import { language } from "@/i18n";

const RELEASE = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models/";

export interface ModelFile {
  file: string;
  bytes: number;
  sha256: string;
}
export interface Model extends ModelFile {
  id: string;
  langs: string[];
}
export const urlOf = (f: ModelFile) => RELEASE + f.file;

/** What every language needs: finding speech, telling languages apart, and splitting long text into paragraphs. */
export const BASE: Record<"vad" | "lid" | "para", ModelFile> = {
  vad: { file: "silero_vad.onnx.gz", bytes: 1936861, sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13" },
  lid: { file: "tinylid.bin.gz", bytes: 3877996, sha256: "40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876" },
  para: { file: "tinypar.tpar.gz", bytes: 714826, sha256: "cc84c450dd4e4fd84932e09f1e4154cced22ce2026a2e949d26ceeca072a4d50" },
};

export const MODELS: Model[] = [
  { id: "am", langs: ["am"], file: "am.tzf.gz", bytes: 36730123, sha256: "51a75b6df8bdc1b1d220015c5a9849499dfe63b8e1c59b7e9d4fa5777f6bb827" },
  { id: "ar", langs: ["ar", "ar-EG", "ar-Levantine", "ar-Gulf", "ar-IQ", "ar-MA", "ar-DZ", "ar-TN", "ar-LY", "ar-SD", "ar-YE", "ar-MR"], file: "ar.tzf.gz", bytes: 31288180, sha256: "ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3" },
  { id: "be", langs: ["be"], file: "be.tzf.gz", bytes: 36771925, sha256: "550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744" },
  { id: "bg-sr-hr-bs-sl-mk", langs: ["bg", "sr", "sr_latn", "hr", "bs", "sl", "mk"], file: "bg-sr-hr-bs-sl-mk.tzf.gz", bytes: 36792910, sha256: "5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189" },
  { id: "bn", langs: ["bn"], file: "bn.tzf.gz", bytes: 35834382, sha256: "acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791" },
  { id: "el", langs: ["el"], file: "el.tzf.gz", bytes: 35845004, sha256: "d3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361" },
  { id: "en-es-it-pt", langs: ["en", "es", "it", "pt"], file: "en-es-it-pt.tzf.gz", bytes: 32201841, sha256: "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20" },
  { id: "en-fa", langs: ["en", "fa"], file: "en-fa.tzf.gz", bytes: 30111631, sha256: "026ec5da9f9eede7619f2c18e1fe2766a389dd6368f998572d2edc7cb9e36411" },
  { id: "en-km", langs: ["en", "km"], file: "en-km.tzf.gz", bytes: 30127841, sha256: "3c967ecf85208ef859f8610084df306b844f01a82f072aeda1413f960774d590" },
  { id: "en-ru-uk", langs: ["en", "ru", "uk"], file: "en-ru-uk.tzf.gz", bytes: 33400935, sha256: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53" },
  { id: "fa", langs: ["fa"], file: "fa.tzf.gz", bytes: 35815690, sha256: "88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f" },
  { id: "fr-de", langs: ["fr", "de"], file: "fr-de.tzf.gz", bytes: 32274593, sha256: "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226" },
  { id: "gu-bn-pa-si-or-as", langs: ["gu", "bn", "pa", "si", "or", "as"], file: "gu-bn-pa-si-or-as.tzf.gz", bytes: 38290793, sha256: "5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d" },
  { id: "he", langs: ["he"], file: "he.tzf.gz", bytes: 37799563, sha256: "dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365" },
  { id: "hi-mr-ur", langs: ["hi", "hi-Deva", "mr", "mr-Deva", "ur"], file: "hi-mr-ur.tzf.gz", bytes: 31845582, sha256: "e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed" },
  { id: "hu-fi-et", langs: ["hu", "fi", "et"], file: "hu-fi-et.tzf.gz", bytes: 37774766, sha256: "1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353" },
  { id: "id-ms", langs: ["id", "ms"], file: "id-ms.tzf.gz", bytes: 31307736, sha256: "5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac" },
  { id: "ja", langs: ["ja", "ja-Hira", "ja-Kana"], file: "ja.tzf.gz", bytes: 38764152, sha256: "a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7" },
  { id: "ka-hy", langs: ["ka", "hy"], file: "ka-hy.tzf.gz", bytes: 36813389, sha256: "28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b" },
  { id: "kk-ky", langs: ["kk", "ky"], file: "kk-ky.tzf.gz", bytes: 37766858, sha256: "9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12" },
  { id: "ko", langs: ["ko"], file: "ko.tzf.gz", bytes: 37771646, sha256: "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0" },
  { id: "ku", langs: ["ku-Kurmanji", "ku-Sorani"], file: "ku.tzf.gz", bytes: 36787158, sha256: "142e1985f19571e75761fecd7d40d27d67f6c21090e4245cdebbb28205b08ae8" },
  { id: "lt-lv", langs: ["lt", "lv"], file: "lt-lv.tzf.gz", bytes: 36807639, sha256: "908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991" },
  { id: "mn", langs: ["mn"], file: "mn.tzf.gz", bytes: 36715471, sha256: "4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295" },
  { id: "my", langs: ["my"], file: "my.tzf.gz", bytes: 35838550, sha256: "d0deec7b8c745e5f66424c3b98e745d300b0c5f881372a040216dfcbdffda7ce" },
  { id: "nl-sv-no-da-is-af", langs: ["nl", "sv", "no-Bokmål", "no-Nynorsk", "da", "is", "af"], file: "nl-sv-no-da-is-af.tzf.gz", bytes: 38278216, sha256: "f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234" },
  { id: "pl-cs-sk", langs: ["pl", "cs", "sk"], file: "pl-cs-sk.tzf.gz", bytes: 31813763, sha256: "66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd" },
  { id: "ro-sq", langs: ["ro", "sq"], file: "ro-sq.tzf.gz", bytes: 36809390, sha256: "3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91" },
  { id: "ta-te-kn-ml", langs: ["ta", "te", "kn", "ml"], file: "ta-te-kn-ml.tzf.gz", bytes: 38749394, sha256: "650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853" },
  { id: "tg", langs: ["tg"], file: "tg.tzf.gz", bytes: 36742394, sha256: "362f72d70df36b7c7dfeb78b440165d2c3035468dcb39eed0997aa371ebe2f69" },
  { id: "th-lo", langs: ["th", "lo"], file: "th-lo.tzf.gz", bytes: 36804870, sha256: "0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8" },
  { id: "tk", langs: ["tk"], file: "tk.tzf.gz", bytes: 36778359, sha256: "17c8a03f92f6a80f3d20536fea81b685b8fe801f7b2226c767cf0f27fb27c967" },
  { id: "tr-az", langs: ["tr", "az"], file: "tr-az.tzf.gz", bytes: 31313496, sha256: "8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78" },
  { id: "tt-ba", langs: ["tt", "ba"], file: "tt-ba.tzf.gz", bytes: 37754681, sha256: "3417ec872ce7cd9fff0935534a01d788d05b66d5c3e1b6c84f2b46d020442052" },
  { id: "uz", langs: ["en", "uz-Latn", "uz-Latin-Russian", "uz-Cyrl"], file: "uz.tzf.gz", bytes: 34192838, sha256: "28593eb4d94907077162a508c3953913e25ee1ae7e1c49888812e86e4a955546" },
  { id: "vi", langs: ["vi"], file: "vi.tzf.gz", bytes: 36794068, sha256: "57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe" },
  { id: "yue", langs: ["yue"], file: "yue.tzf.gz", bytes: 39728127, sha256: "8e7cce5aed5c546930259bb7f0eb5073b72194c2a403775b5b30e00c32fec29e" },
  { id: "zh", langs: ["zh-Hans", "zh-Hant"], file: "zh.tzf.gz", bytes: 37248428, sha256: "533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59" },
];

export const baseLang = (code: string) => code.split(/[-_]/)[0]!.toLowerCase();

/** One spelling of each language, for telling languages apart by ear. The first one listed is the usual one. */
export const SPOKEN: string[] = [...new Map(MODELS.flatMap((m) => m.langs).map((l) => [baseLang(l) === "ku" ? l : baseLang(l), l] as const).reverse()).values()].reverse();

/** The model to write a language with: one that's here already, else the one that also covers most of the person's own languages. */
export function modelFor(lang: string, installed: readonly string[], own: readonly string[] = []): Model | null {
  const fits = MODELS.filter((m) => m.langs.some((l) => l === lang || baseLang(l) === baseLang(lang)));
  const mine = new Set(own.map(baseLang));
  const score = (m: Model) => (installed.includes(m.id) ? 1000 : 0) + new Set(m.langs.map(baseLang).filter((l) => mine.has(l))).size * 10 + m.langs.length * 0.1;
  return fits.sort((a, b) => score(b) - score(a))[0] ?? null;
}

/** A language's name for people, such as "Ukrainian". */
export function langName(code: string): string {
  const [base, variant] = code.split(/[-_]/) as [string, string?];
  const name = new Intl.DisplayNames([language], { type: "language", fallback: "code" }).of(base) ?? base;
  const more = variant && !["Bokmål", "Deva"].includes(variant) ? ({ latn: "Latin", Latn: "Latin", Cyrl: "Cyrillic", Hans: "Simplified", Hant: "Traditional", Hira: "Hiragana", Kana: "Katakana" }[variant] ?? variant) : null;
  return more ? `${name} (${more})` : name;
}
