import { locale, plural, tr } from "@/i18n";
import { getSettings } from "@/settings";

const hour12 = () => {
  const s = getSettings().time24h;
  return s === null ? undefined : !s;
};
/** toLocaleString looks the language and its rules up again for every date. In a list of 150 chats that took most of a frame. */
const made = new Map<string, Intl.DateTimeFormat>();
function format(ts: number, options: Intl.DateTimeFormatOptions): string {
  const key = JSON.stringify(options);
  let f = made.get(key);
  if (!f) made.set(key, (f = new Intl.DateTimeFormat(locale, options)));
  return f.format(ts);
}
// Someone may travel, or change the phone's language.
globalThis.addEventListener?.("focus", () => made.clear());

export const timeOf = (ts: number) => format(ts, { hour: "numeric", minute: "2-digit", hour12: hour12() });

export const dayKey = (ts: number) => new Date(ts).toDateString();
const daysAgo = (ts: number) => {
  const a = new Date(ts).setHours(0, 0, 0, 0);
  const b = new Date().setHours(0, 0, 0, 0);
  return Math.round((b - a) / 86_400_000);
};
/** "Today", "Yesterday", "March 3", "March 3, 2024" */
export function dayLabel(ts: number): string {
  const n = daysAgo(ts);
  if (n === 0) return tr`Today`;
  if (n === 1) return tr`Yesterday`;
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return format(ts, { month: "long", day: "numeric", year: sameYear ? undefined : "numeric" });
}
/** The day by its date, also for today. */
export const longDate = (ts: number) => format(ts, { month: "long", day: "numeric", year: "numeric" });
/** Compact date for the chat list: time today, weekday this week, date otherwise. */
export function listTime(ts: number): string {
  if (!ts) return "";
  const n = daysAgo(ts);
  if (n <= 0) return timeOf(ts);
  if (n < 7) return format(ts, { weekday: "short" });
  return format(ts, n < 330 ? { month: "short", day: "numeric" } : { day: "2-digit", month: "2-digit", year: "2-digit" });
}
export const fullTime = (ts: number) => tr`${dayLabel(ts)} at ${timeOf(ts)}`;

export function lastSeen(presence: string | undefined, agoMs: number | undefined, active: boolean | undefined): string {
  if (active || presence === "online") return tr`online`;
  if (agoMs === undefined || agoMs === null) return tr`last seen recently`;
  const mins = Math.floor(agoMs / 60_000);
  if (mins < 1) return tr`last seen just now`;
  if (mins < 60) return tr`last seen ${plural(mins, "minute")} ago`;
  const ts = Date.now() - agoMs;
  const n = daysAgo(ts);
  if (n === 0) return tr`last seen at ${timeOf(ts)}`;
  if (n === 1) return tr`last seen yesterday at ${timeOf(ts)}`;
  return tr`last seen ${new Date(ts).toLocaleDateString(locale)}`;
}
export function duration(ms: number | undefined): string {
  const s = Math.max(0, Math.round((ms ?? 0) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${m}:${String(s % 60).padStart(2, "0")}`;
}
export function fileSize(bytes: number | undefined): string {
  if (!bytes) return tr`0 B`;
  const u = [tr`B`, tr`KB`, tr`MB`, tr`GB`];
  const i = Math.min(u.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i && bytes / 1024 ** i < 10 ? 1 : 0)} ${u[i]}`;
}
export const compactCount = (n: number) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`);
export { plural };
