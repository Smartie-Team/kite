import { getSettings, useSettings, type Settings } from "./settings";
import { setStatusBarStyle } from "./platform";

const darkQuery = matchMedia("(prefers-color-scheme: dark)");
export const isDark = (s: Settings = getSettings()) => s.theme === "dark" || (s.theme === "system" && darkQuery.matches);

/** White or black text, whichever reads better on the accent colour. */
function textOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? "#000" : "#fff";
}

function apply(): void {
  const s = getSettings();
  const dark = isDark(s);
  const root = document.documentElement;
  root.dataset.theme = dark ? s.darkStyle : "light";
  root.toggleAttribute("data-reduce-motion", s.reduceMotion || matchMedia("(prefers-reduced-motion: reduce)").matches);
  root.style.setProperty("--accent", s.accent);
  root.style.setProperty("--on-accent", textOn(s.accent));
  root.style.setProperty("--text-size", `${s.textSize}px`);
  root.style.setProperty("--bubble-r", `${s.bubbleRadius}px`);
  root.style.colorScheme = dark ? "dark" : "light";
  const bar = getComputedStyle(root).getPropertyValue("--bg-bar").trim();
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => (m.removeAttribute("media"), m.setAttribute("content", bar || "#ffffff")));
  void setStatusBarStyle(dark, s.theme, s.darkStyle === "midnight" ? "#000000" : "#1a1b20");
}
export function watchTheme(): void {
  apply();
  darkQuery.addEventListener("change", apply);
  useSettings.subscribe(apply);
}
