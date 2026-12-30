import { getSettings, useSettings, type Settings } from "./settings";
import { platform, setStatusBarStyle } from "./platform";

const darkQuery = matchMedia("(prefers-color-scheme: dark)");
export const isDark = (s: Settings = getSettings()) => s.theme === "dark" || (s.theme === "system" && darkQuery.matches);

const parts = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
function luminance(rgb: readonly number[]): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** White or black text, whichever reads better on the accent colour. */
const textOn = (hex: string) => (luminance(parts(hex)) > 0.45 ? "#000" : "#fff");

/** The accent as text on a light page: as chosen if it reads well there, otherwise only as much darker as it takes (4.5:1). */
export function inkOf(hex: string, page = "#f4f3ef"): string {
  const most = (luminance(parts(page)) + 0.05) / 4.5 - 0.05;
  let rgb: number[] = parts(hex);
  while (luminance(rgb) > most) rgb = rgb.map((v) => Math.floor(v * 0.97));
  return `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** The accent behind the words on a button, dark enough for white ones. */
export const fillOf = (hex: string) => (textOn(hex) === "#fff" ? inkOf(hex, "#ffffff") : hex);

/** What iOS calls body text, in pixels. 17 unless someone has changed it, up to 53 with the sizes for accessibility. */
let systemBody = 17;
/** The size of messages, and by how much the rest of the text grows or shrinks. Rows and headers only have room for so much. */
export function sizesFor(s: Pick<Settings, "systemTextSize" | "textSize">, body = systemBody, ios = platform === "ios"): { text: number; ui: number } {
  if (!ios || !s.systemTextSize) return { text: s.textSize, ui: 1 };
  const k = body / 17;
  return { text: Math.round(Math.min(34, 16 * k)), ui: Math.round(Math.min(1.4, k) * 100) / 100 };
}
/** WebKit draws this element in the size from the settings of the iPhone, and says so when it changes. */
function watchSystemSize(): void {
  const probe = document.createElement("div");
  probe.className = "text-probe";
  probe.ariaHidden = "true";
  document.body.append(probe);
  const look = () => {
    const now = parseFloat(getComputedStyle(probe).fontSize);
    // The smallest on an iPhone is 14. A Mac says 13, whatever its settings.
    if (now >= 14 && now !== systemBody) (systemBody = now, apply());
  };
  new ResizeObserver(look).observe(probe);
  look();
}

function apply(): void {
  const s = getSettings();
  const dark = isDark(s);
  const root = document.documentElement;
  root.dataset.theme = dark ? s.darkStyle : "light";
  root.toggleAttribute("data-reduce-motion", s.reduceMotion || matchMedia("(prefers-reduced-motion: reduce)").matches);
  root.style.setProperty("--accent", s.accent);
  root.style.setProperty("--accent-ink", inkOf(s.accent));
  root.style.setProperty("--wp-own", s.wallpaperColor);
  root.style.setProperty("--wp-own-dark", dimmed(s.wallpaperColor));
  root.style.setProperty("--on-accent", textOn(s.accent));
  root.style.setProperty("--accent-fill", fillOf(s.accent));
  const size = sizesFor(s);
  root.style.setProperty("--text-size", `${size.text}px`);
  root.style.setProperty("--ui", String(size.ui));
  root.style.setProperty("--ui-bar", String(Math.min(size.ui, 1.15)));
  root.style.setProperty("--bubble-r", `${s.bubbleRadius}px`);
  root.style.colorScheme = dark ? "dark" : "light";
  const bar = getComputedStyle(root).getPropertyValue("--bg-bar").trim();
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => (m.removeAttribute("media"), m.setAttribute("content", bar || "#ffffff")));
  void setStatusBarStyle(dark, s.theme, s.darkStyle === "midnight" ? "#000000" : "#1a1b20");
}
export function watchTheme(): void {
  if (platform === "ios") watchSystemSize();
  apply();
  darkQuery.addEventListener("change", apply);
  useSettings.subscribe(apply);
}

/** A light colour someone chose by day would glare at night. The same colour, only as bright as a dark theme allows. */
export function dimmed(hex: string, most = 44): string {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const bright = 0.299 * rgb[0]! + 0.587 * rgb[1]! + 0.114 * rgb[2]!;
  return `#${rgb.map((c) => Math.round(c * Math.min(1, most / (bright || 1))).toString(16).padStart(2, "0")).join("")}`;
}
