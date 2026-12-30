import { useClient } from "@/matrix/client";
import { startAgain } from "@/matrix/recover";
import { chosenLanguage, language, LANGUAGES, setLanguage, tr, type Language } from "@/i18n";
import { DEFAULTS, setSettings, useSettings, type DarkStyle, type OptionalTab, type ThemeMode, type Wallpaper } from "@/settings";
import { isTouch, platform } from "@/platform";
import { openSystemSettings } from "@/platform/photos";
import { Icon, type IconName } from "@/ui/Icon";
import { Row, Section, ToggleRow } from "@/ui/kit";
import { openModal, closeModal } from "@/ui/store";
import { Button, Dialog, PickRow } from "@/ui/kit";
import { openMenu } from "@/ui/store";
import { EmojiPicker } from "../chat/EmojiPanel";

const ACCENTS = ["#3a78e8", "#34a853", "#e2574c", "#f2803d", "#a35bd6", "#e0529c", "#14a3a8", "#5b6770"];
const WALLPAPERS: [Wallpaper, string][] = [["dawn", tr`Dawn`], ["meadow", tr`Meadow`], ["sky", tr`Sky`], ["peach", tr`Peach`], ["lilac", tr`Lilac`], ["graphite", tr`Graphite`], ["plain", tr`Plain`]];

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return <div className="segmented" role="radiogroup" aria-label={label}>{options.map(([v, text]) => <button key={v} type="button" role="radio" aria-checked={v === value} aria-selected={v === value} onClick={() => onChange(v)}>{text}</button>)}</div>;
}

const TABS: [OptionalTab, string, IconName][] = [["contacts", tr`Contacts`, "user"], ["calls", tr`Calls`, "phone"], ["threads", tr`Inbox`, "inbox"]];

export function Appearance() {
  const s = useSettings();
  const client = useClient();
  return (
    <>
      <div className="theme-preview chat" data-wallpaper={s.wallpaper} data-pattern={s.wallpaperPattern || undefined} aria-hidden>
        <div className="group other"><div className="group-items"><div className="message other" data-first data-last><div className="bubble-wrap"><div className="bubble" data-tail><div className="text">{tr`Does this look right? 👀`}</div></div></div></div></div></div>
        <div className="group own"><div className="group-items"><div className="message own" data-first data-last><div className="bubble-wrap"><div className="bubble" data-tail><div className="text">{tr`Looks great to me`}</div></div></div></div></div></div>
      </div>
      <Section title={tr`Theme`}>
        <div className="section-pad">
          <Segmented<ThemeMode> label={tr`Theme`} value={s.theme} options={[["system", tr`System`], ["light", tr`Light`], ["dark", tr`Dark`]]} onChange={(theme) => setSettings({ theme })} />
          <Segmented<DarkStyle> label={tr`Dark style`} value={s.darkStyle} options={[["night", tr`Blue night`], ["midnight", tr`Black`]]} onChange={(darkStyle) => setSettings({ darkStyle })} />
        </div>
      </Section>
      <Section title={tr`Accent colour`}>
        <div className="swatches">
          {ACCENTS.map((c) => <button key={c} type="button" style={{ background: c }} aria-label={tr`Accent ${c}`} aria-pressed={s.accent === c} onClick={() => setSettings({ accent: c })}>{s.accent === c && <Icon name="check" size={18} stroke={3} />}</button>)}
          <label className="swatch-custom" title={tr`Custom colour`}><Icon name="palette" size={18} /><input type="color" value={s.accent} aria-label={tr`Custom accent colour`} onChange={(e) => setSettings({ accent: e.target.value })} /></label>
        </div>
      </Section>
      <Section title={tr`Chat background`}>
        <div className="wallpapers">{WALLPAPERS.map(([id, name]) => <button key={id} type="button" className="chat" data-wallpaper={id} data-pattern={s.wallpaperPattern || undefined} aria-pressed={s.wallpaper === id} onClick={() => setSettings({ wallpaper: id })}><span>{name}</span></button>)}
          <label className="chat" data-wallpaper="custom" data-pattern={s.wallpaperPattern || undefined} data-on={s.wallpaper === "custom" || undefined} onClick={() => setSettings({ wallpaper: "custom" })}>
            <span><Icon name="palette" size={13} /> {tr`Colour`}</span><input type="color" value={s.wallpaperColor} aria-label={tr`Background colour`} onChange={(e) => setSettings({ wallpaper: "custom", wallpaperColor: e.target.value })} />
          </label></div>
        <ToggleRow title={tr`Pattern`} checked={s.wallpaperPattern} onChange={(v) => setSettings({ wallpaperPattern: v })} />
      </Section>
      <Section title={tr`Messages`}>
        {platform === "ios" && <ToggleRow title={tr`Text size from iPhone settings`} subtitle={tr`As large as in your other apps`} checked={s.systemTextSize} onChange={(v) => setSettings({ systemTextSize: v })} />}
        {!(platform === "ios" && s.systemTextSize) && <Slider label={tr`Text size`} value={s.textSize} min={12} max={26} unit="px" onChange={(textSize) => setSettings({ textSize })} />}
        <Slider label={tr`Corner rounding`} value={s.bubbleRadius} min={4} max={20} unit="px" onChange={(bubbleRadius) => setSettings({ bubbleRadius })} />
        <ToggleRow title={tr`Large emoji`} subtitle={tr`Emoji-only messages show bigger`} checked={s.bigEmoji} onChange={(v) => setSettings({ bigEmoji: v })} />
        <Row title={tr`Quick reaction`} subtitle={isTouch ? tr`First in the reaction bar` : tr`Shown when you point at a message`} value={<span className="emoji big">{s.quickReaction}</span>} onClick={() => openModal(<Dialog title={tr`Quick reaction`} actions={<Button variant="plain" onClick={closeModal}>{tr`Cancel`}</Button>}><div className="emoji-dialog"><EmojiPicker onPick={(e) => (setSettings({ quickReaction: e }), closeModal())} /></div></Dialog>)} />
        {isTouch && <ToggleRow title={tr`Pull up for the next chat`} subtitle={tr`Past the newest message, it opens the next unread chat or thread`} checked={s.pullForNext} onChange={(v) => setSettings({ pullForNext: v })} />}
        {!isTouch && <ToggleRow title={tr`Send with Enter`} subtitle={s.sendWithEnter ? tr`Shift+Enter starts a new line` : tr`Enter starts a new line`} checked={s.sendWithEnter} onChange={(v) => setSettings({ sendWithEnter: v })} />}
      </Section>
      <Section title={tr`Tabs`} footer={tr`You can also hold a tab to hide it. Unread replies in threads still show in the chat list.`}>
        {TABS.map(([id, title, icon]) => <ToggleRow key={id} icon={icon} title={title} checked={!s.hiddenTabs.includes(id)} onChange={(on) => setSettings({ hiddenTabs: on ? s.hiddenTabs.filter((t) => t !== id) : [...s.hiddenTabs, id] })} />)}
      </Section>
      <Section title={tr`Other`} footer={tr`Colours, the background, tabs, the quick reaction and the time format are the same on all your devices. Theme, text size and motion stay on this one.`}>
        {platform === "ios"
          ? <Row title={tr`Language`} subtitle={tr`Set for Kite in the iPhone's settings`} value={LANGUAGES[language]} chevron onClick={() => openSystemSettings()} />
          : <PickRow title={tr`Language`} subtitle={tr`Kite starts again to change the language`} value={chosenLanguage() ? LANGUAGES[language] : tr`Automatic`} onPick={(at) => openMenu(([[tr`Automatic`, null], ...Object.entries(LANGUAGES).map(([l, name]) => [name, l])] as [string, Language | null][]).map(([label, l]) => ({ label, checked: chosenLanguage() === l, onSelect: () => void startAgain(client, () => setLanguage(l)) })), at)} />}
        <PickRow title={tr`Time format`} value={s.time24h === null ? tr`Automatic` : s.time24h ? tr`24-hour` : tr`12-hour`} onPick={(at) => openMenu(([[tr`Automatic`, null], [tr`24-hour`, true], [tr`12-hour`, false]] as const).map(([label, v]) => ({ label, checked: s.time24h === v, onSelect: () => setSettings({ time24h: v }) })), at)} />
        <ToggleRow title={tr`Reduce motion`} checked={s.reduceMotion} onChange={(v) => setSettings({ reduceMotion: v })} />
        <Row accent title={tr`Reset appearance`} onClick={() => setSettings({ theme: DEFAULTS.theme, darkStyle: DEFAULTS.darkStyle, accent: DEFAULTS.accent, wallpaper: DEFAULTS.wallpaper, wallpaperColor: DEFAULTS.wallpaperColor, wallpaperPattern: DEFAULTS.wallpaperPattern, textSize: DEFAULTS.textSize, systemTextSize: DEFAULTS.systemTextSize, bubbleRadius: DEFAULTS.bubbleRadius })} />
      </Section>
    </>
  );
}
function Slider({ label, value, min, max, unit, onChange }: { label: string; value: number; min: number; max: number; unit: string; onChange: (v: number) => void }) {
  return <label className="slider-row"><span>{label}<b>{value}{unit}</b></span><input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} /></label>;
}
