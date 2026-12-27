import { setSettings, useSettings } from "@/settings";
import { canHear, downloadModel, downloadSize, langName, loadInstalled, MODELS, removeModel, speaks, useSpeech, baseLang } from "@/speech";
import { confirmDialog } from "@/ui/confirm";
import { useAsync } from "@/ui/hooks";
import { PickRow, Row, Section, ToggleRow } from "@/ui/kit";
import { attempt, openMenu } from "@/ui/store";
import { fileSize } from "@/ui/time";

const namesOf = (langs: string[]) => [...new Set(langs.map(baseLang))].map(langName).join(", ");
const SENDS = { both: "Voice and text", voice: "Only voice", text: "Only text" };
export function Speech() {
  const { liveText, speechLang, voiceSend } = useSettings();
  const { installed, progress } = useSpeech();
  useAsync(loadInstalled, []);
  if (!canHear) return <Section footer="This browser is too old to turn speech into text."><Row title="Not available" /></Section>;
  const own = speaks().map(baseLang);
  const mine = (m: (typeof MODELS)[number]) => (installed?.includes(m.id) ? 100 : 0) + m.langs.filter((l) => own.includes(baseLang(l))).length;
  const models = [...MODELS].sort((a, b) => mine(b) - mine(a) || namesOf(a.langs).localeCompare(namesOf(b.langs)));
  const langs = [...new Set(MODELS.filter((m) => installed?.includes(m.id)).flatMap((m) => m.langs))];
  return (
    <>
      <Section footer="This happens on your device. No company or server listens in. Tap →A on a voice or video message to read it.">
        <ToggleRow title="Text while recording" subtitle="See your words, and send them with your voice or instead of it" checked={liveText} onChange={(v) => setSettings({ liveText: v })} />
        {liveText && <PickRow title="A recording sends" value={SENDS[voiceSend]} onPick={(at) => openMenu((["both", "voice", "text"] as const).map((v) => ({ label: SENDS[v], checked: voiceSend === v, onSelect: () => setSettings({ voiceSend: v }) })), at)} />}
        <PickRow title="Language you speak" value={speechLang ? langName(speechLang) : "Automatic"} onPick={(at) => openMenu([{ label: "Automatic", checked: !speechLang, onSelect: () => setSettings({ speechLang: null }) }, ...langs.map((l) => ({ label: langName(l), checked: speechLang === l, onSelect: () => setSettings({ speechLang: l }) }))], at)} />
      </Section>
      <Section title="Languages" footer="Speech recognition by Telegram (tinyasr, GPL 3.0 or later). The files come from its page on Hugging Face, which sees your IP address when you download.">
        {models.map((m) => {
          const here = installed?.includes(m.id);
          const p = progress[m.id];
          return (
            <Row key={m.id} title={namesOf(m.langs)} subtitle={fileSize(here ? m.bytes : downloadSize(m))} accent={!here}
              value={p !== undefined ? `${Math.round(p * 100)}%` : here ? "Remove" : "Download"} disabled={p !== undefined || installed === null}
              onClick={() => here
                ? confirmDialog({ title: `Remove ${namesOf(m.langs)}?`, confirm: "Remove", danger: true, onConfirm: async () => (await removeModel(m.id), void (speechLang && m.langs.includes(speechLang) && setSettings({ speechLang: null }))) })
                : attempt(() => downloadModel(m.id))} />
          );
        })}
      </Section>
    </>
  );
}
