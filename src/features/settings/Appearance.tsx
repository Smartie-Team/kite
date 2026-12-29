import { DEFAULTS, setSettings, useSettings, type DarkStyle, type OptionalTab, type ThemeMode, type Wallpaper } from "@/settings";
import { isTouch } from "@/platform";
import { Icon, type IconName } from "@/ui/Icon";
import { Row, Section, ToggleRow } from "@/ui/kit";
import { openModal, closeModal } from "@/ui/store";
import { Button, Dialog, PickRow } from "@/ui/kit";
import { openMenu } from "@/ui/store";
import { EmojiPicker } from "../chat/EmojiPanel";

const ACCENTS = ["#3a78e8", "#34a853", "#e2574c", "#f2803d", "#a35bd6", "#e0529c", "#14a3a8", "#5b6770"];
const WALLPAPERS: [Wallpaper, string][] = [["dawn", "Dawn"], ["meadow", "Meadow"], ["sky", "Sky"], ["peach", "Peach"], ["lilac", "Lilac"], ["graphite", "Graphite"], ["plain", "Plain"]];

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return <div className="segmented" role="radiogroup" aria-label={label}>{options.map(([v, text]) => <button key={v} type="button" role="radio" aria-checked={v === value} aria-selected={v === value} onClick={() => onChange(v)}>{text}</button>)}</div>;
}

const TABS: [OptionalTab, string, IconName][] = [["contacts", "Contacts", "user"], ["calls", "Calls", "phone"], ["threads", "Inbox", "inbox"]];

export function Appearance() {
  const s = useSettings();
  return (
    <>
      <div className="theme-preview chat" data-wallpaper={s.wallpaper} data-pattern={s.wallpaperPattern || undefined} aria-hidden>
        <div className="group other"><div className="group-items"><div className="message other" data-first data-last><div className="bubble-wrap"><div className="bubble" data-tail><div className="text">Does this look right? 👀</div></div></div></div></div></div>
        <div className="group own"><div className="group-items"><div className="message own" data-first data-last><div className="bubble-wrap"><div className="bubble" data-tail><div className="text">Looks great to me</div></div></div></div></div></div>
      </div>
      <Section title="Theme">
        <div className="section-pad">
          <Segmented<ThemeMode> label="Theme" value={s.theme} options={[["system", "System"], ["light", "Light"], ["dark", "Dark"]]} onChange={(theme) => setSettings({ theme })} />
          <Segmented<DarkStyle> label="Dark style" value={s.darkStyle} options={[["night", "Blue night"], ["midnight", "Black"]]} onChange={(darkStyle) => setSettings({ darkStyle })} />
        </div>
      </Section>
      <Section title="Accent colour">
        <div className="swatches">
          {ACCENTS.map((c) => <button key={c} type="button" style={{ background: c }} aria-label={`Accent ${c}`} aria-pressed={s.accent === c} onClick={() => setSettings({ accent: c })}>{s.accent === c && <Icon name="check" size={18} stroke={3} />}</button>)}
          <label className="swatch-custom" title="Custom colour"><Icon name="palette" size={18} /><input type="color" value={s.accent} aria-label="Custom accent colour" onChange={(e) => setSettings({ accent: e.target.value })} /></label>
        </div>
      </Section>
      <Section title="Chat background">
        <div className="wallpapers">{WALLPAPERS.map(([id, name]) => <button key={id} type="button" className="chat" data-wallpaper={id} data-pattern={s.wallpaperPattern || undefined} aria-pressed={s.wallpaper === id} onClick={() => setSettings({ wallpaper: id })}><span>{name}</span></button>)}
          <label className="chat" data-wallpaper="custom" data-pattern={s.wallpaperPattern || undefined} data-on={s.wallpaper === "custom" || undefined} onClick={() => setSettings({ wallpaper: "custom" })}>
            <span><Icon name="palette" size={13} /> Colour</span><input type="color" value={s.wallpaperColor} aria-label="Background colour" onChange={(e) => setSettings({ wallpaper: "custom", wallpaperColor: e.target.value })} />
          </label></div>
        <ToggleRow title="Pattern" checked={s.wallpaperPattern} onChange={(v) => setSettings({ wallpaperPattern: v })} />
      </Section>
      <Section title="Messages">
        <Slider label="Text size" value={s.textSize} min={12} max={26} unit="px" onChange={(textSize) => setSettings({ textSize })} />
        <Slider label="Corner rounding" value={s.bubbleRadius} min={4} max={20} unit="px" onChange={(bubbleRadius) => setSettings({ bubbleRadius })} />
        <ToggleRow title="Large emoji" subtitle="Emoji-only messages show bigger" checked={s.bigEmoji} onChange={(v) => setSettings({ bigEmoji: v })} />
        <Row title="Quick reaction" subtitle={isTouch ? "First in the reaction bar" : "Shown when you point at a message"} value={<span className="emoji big">{s.quickReaction}</span>} onClick={() => openModal(<Dialog title="Quick reaction" actions={<Button variant="plain" onClick={closeModal}>Cancel</Button>}><div className="emoji-dialog"><EmojiPicker onPick={(e) => (setSettings({ quickReaction: e }), closeModal())} /></div></Dialog>)} />
        {isTouch && <ToggleRow title="Pull up for the next chat" subtitle="Past the newest message, it opens the next unread chat or thread" checked={s.pullForNext} onChange={(v) => setSettings({ pullForNext: v })} />}
        {!isTouch && <ToggleRow title="Send with Enter" subtitle={s.sendWithEnter ? "Shift+Enter starts a new line" : "Enter starts a new line"} checked={s.sendWithEnter} onChange={(v) => setSettings({ sendWithEnter: v })} />}
      </Section>
      <Section title="Tabs" footer="You can also hold a tab to hide it. Unread replies in threads still show in the chat list.">
        {TABS.map(([id, title, icon]) => <ToggleRow key={id} icon={icon} title={title} checked={!s.hiddenTabs.includes(id)} onChange={(on) => setSettings({ hiddenTabs: on ? s.hiddenTabs.filter((t) => t !== id) : [...s.hiddenTabs, id] })} />)}
      </Section>
      <Section title="Other" footer="Colours, the background, tabs, the quick reaction and the time format are the same on all your devices. Theme, text size and motion stay on this one.">
        <PickRow title="Time format" value={s.time24h === null ? "Automatic" : s.time24h ? "24-hour" : "12-hour"} onPick={(at) => openMenu(([["Automatic", null], ["24-hour", true], ["12-hour", false]] as const).map(([label, v]) => ({ label, checked: s.time24h === v, onSelect: () => setSettings({ time24h: v }) })), at)} />
        <ToggleRow title="Reduce motion" checked={s.reduceMotion} onChange={(v) => setSettings({ reduceMotion: v })} />
        <Row accent title="Reset appearance" onClick={() => setSettings({ theme: DEFAULTS.theme, darkStyle: DEFAULTS.darkStyle, accent: DEFAULTS.accent, wallpaper: DEFAULTS.wallpaper, wallpaperColor: DEFAULTS.wallpaperColor, wallpaperPattern: DEFAULTS.wallpaperPattern, textSize: DEFAULTS.textSize, bubbleRadius: DEFAULTS.bubbleRadius })} />
      </Section>
    </>
  );
}
function Slider({ label, value, min, max, unit, onChange }: { label: string; value: number; min: number; max: number; unit: string; onChange: (v: number) => void }) {
  return <label className="slider-row"><span>{label}<b>{value}{unit}</b></span><input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} /></label>;
}
