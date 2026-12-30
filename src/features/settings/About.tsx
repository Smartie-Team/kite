import { tr } from "@/i18n";
import { useState } from "react";
import { APP_NAME, SOURCE_URL } from "@/config";
import { lastRestart } from "@/matrix/recover";
import { roundLog } from "@/matrix/rounds";
import { copyText, openExternal } from "@/platform";
import { useAsync } from "@/ui/hooks";
import { Row, Section } from "@/ui/kit";
import { toast } from "@/ui/store";
import { fullTime } from "@/ui/time";
import { openSettings } from "./Settings";

/** Parts that aren't in the bundle's own list, because they don't come from npm. */
const PARTS: [string, string, string][] = [
  ["tinyasr", tr`Speech to text, by Telegram. GPL 3.0 or later`, "https://github.com/dkaraush/tinyasr"],
  ["Telegram for iOS", tr`Parts of the motion. GPL 2.0 or later`, "https://github.com/TelegramMessenger/Telegram-iOS"],
  ["Silero VAD", tr`Finds speech in a recording. MIT`, "https://github.com/snakers4/silero-vad"],
  ["llama.cpp", tr`Runs the language model. MIT`, "https://github.com/ggml-org/llama.cpp"],
  ["Gemma 4", tr`Suggests names for threads, if you download it. Apache 2.0`, "https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF"],
];

export function About() {
  const [restarted] = useState(lastRestart);
  return (
    <>
      <Section footer={tr`${APP_NAME} is free software under the GNU General Public License, version 3 or later. It comes without any warranty. It isn't connected to Telegram.`}>
        <Row title={tr`Version`} value={__APP_VERSION__} />
        <Row title={tr`Built`} value={fullTime(__BUILT_AT__)} />
        {restarted && <Row title={tr`Last restarted by itself`} subtitle={restarted.why} value={fullTime(restarted.at)} />}
        <Row title={tr`Copy connection log`} subtitle={tr`When Kite asked for news and how long it took. No names, no messages.`} onClick={() => void copyText(roundLog()).then(() => toast(tr`Copied`))} />
        {SOURCE_URL && <Row accent title={tr`Source code`} onClick={() => void openExternal(SOURCE_URL)} />}
        <Row title={tr`Licence`} chevron onClick={() => void openExternal("https://www.gnu.org/licenses/gpl-3.0.html")} />
      </Section>
      <Section title={tr`Made with`}>
        {PARTS.map(([title, subtitle, url]) => <Row key={title} title={title} subtitle={subtitle} chevron onClick={() => void openExternal(url)} />)}
        <Row title={tr`Libraries`} subtitle={tr`Their licences in full`} chevron onClick={() => openSettings("licences")} />
      </Section>
    </>
  );
}

export function Licences() {
  const { data, error } = useAsync(async () => {
    const res = await fetch("./licences.md");
    if (!res.ok || !/^#/.test(await res.clone().text())) throw new Error("missing");
    return res.text();
  }, []);
  if (error) return <Section footer={tr`Only finished builds have this list.`}><Row title={tr`No list here`} /></Section>;
  return <pre className="licences">{data ?? "…"}</pre>;
}
