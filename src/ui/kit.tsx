import { tr } from "@/i18n";
import { plural } from "./time";
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type CSSProperties, type InputHTMLAttributes, type ReactNode } from "react";
import { useMedia } from "@/matrix/media";
import { Icon, type IconName } from "./Icon";
import { anchorOf, closeModal } from "./store";
import { useContextTrigger, useEvent, useModalFocus } from "./hooks";
import { useSheetDrag } from "./sheetDrag";

/* ---------- avatar ---------- */

export function colorIndex(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return Math.abs(h) % 7;
}
export function initials(name: string): string {
  const words = name.replace(/^[@#!]/, "").split(/[\s_\-.]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const first = (w: string | undefined) => [...(w ?? "").replace(/^[^\p{L}\p{N}]+/u, "")][0] ?? "";
  return (words.length > 1 ? first(words[0]) + first(words.at(-1)) : first(words[0])).toUpperCase() || "?";
}
export function Avatar({ id, name, mxc, size = 54, kind, online }: { id: string; name: string; mxc?: string | null; size?: number; kind?: "saved" | "archive"; online?: boolean }) {
  const px = size * Math.min(2, Math.ceil(devicePixelRatio)) > 96 ? 256 : 96;
  const media = useMedia(mxc && !kind ? { mxc } : null, { thumb: { w: px, h: px, crop: true } });
  return (
    <span className="avatar" data-color={kind ? kind : colorIndex(id)} style={{ "--size": `${size}px` } as CSSProperties} aria-hidden>
      {kind === "saved" ? <Icon name="bookmark" size={size * 0.48} /> : kind === "archive" ? <Icon name="archive" size={size * 0.46} /> : media.url ? <img src={media.url} alt="" draggable={false} /> : initials(name)}
      {online && <i className="online-dot" />}
    </span>
  );
}

/* ---------- buttons and inputs ---------- */

export function IconButton({ icon, label, size, className = "", ...rest }: { icon: IconName; label: string; size?: number } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`icon-btn ${className}`} aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  );
}
export function Button({ variant = "primary", busy, children, className = "", disabled, ...rest }: { variant?: "primary" | "plain" | "danger" | "tinted"; busy?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`btn ${variant} ${className}`} disabled={disabled || busy} {...rest}>
      {busy ? <Spinner size={18} /> : children}
    </button>
  );
}
export function Field({ label, error, hint, ...rest }: { label: string; error?: string | null; hint?: string; ref?: React.Ref<HTMLInputElement> } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="field" data-error={!!error || undefined}>
      <input id={id} placeholder=" " aria-invalid={!!error} aria-describedby={error || hint ? `${id}-d` : undefined} {...rest} />
      <label htmlFor={id}>{label}</label>
      {(error || hint) && <p id={`${id}-d`}>{error || hint}</p>}
    </div>
  );
}
export function TextArea({ label, value, onChange, maxLength }: { label: string; value: string; onChange: (v: string) => void; maxLength?: number }) {
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    ref.current.style.height = "auto";
    ref.current.style.height = `${ref.current.scrollHeight}px`;
  }, [value]);
  return (
    <div className="field">
      <textarea ref={ref} id={id} placeholder=" " rows={1} value={value} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} />
      <label htmlFor={id}>{label}</label>
    </div>
  );
}
export function SearchField({ value, onChange, placeholder = tr`Search`, autoFocus, inputRef, onKeyDown, onFocus }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; inputRef?: React.Ref<HTMLInputElement>; onKeyDown?: React.KeyboardEventHandler; onFocus?: () => void }) {
  return (
    <div className="search-field">
      <Icon name="search" size={18} />
      <input ref={inputRef} type="search" value={value} autoFocus={autoFocus} placeholder={placeholder} aria-label={placeholder} onKeyDown={onKeyDown} onFocus={onFocus} onChange={(e) => onChange(e.target.value)} autoComplete="off" autoCorrect="off" spellCheck={false} />
      {value && <button type="button" aria-label={tr`Clear search`} onClick={() => onChange("")}><Icon name="close" size={14} stroke={2.6} /></button>}
    </div>
  );
}
export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="switch" onClick={() => onChange(!checked)}><i /></button>;
}
export function CheckMark({ checked }: { checked: boolean }) {
  return <span className="checkmark" data-on={checked || undefined} aria-hidden>{checked && <Icon name="check" size={14} stroke={3.2} />}</span>;
}

/* ---------- lists ---------- */

export function Section({ title, footer, children }: { title?: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      {title && <h3>{title}</h3>}
      <div className="section-body">{children}</div>
      {footer && <p className="section-footer">{footer}</p>}
    </section>
  );
}
interface RowProps {
  icon?: IconName;
  /** Background of the rounded icon tile, as in iOS settings. */
  tile?: string;
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  value?: ReactNode;
  chevron?: boolean;
  danger?: boolean;
  accent?: boolean;
  disabled?: boolean;
  selected?: boolean;
  /** One of several choices, and whether it's the chosen one. */
  pressed?: boolean;
  onClick?: () => void;
  onMenu?: (at: { x: number; y: number }) => void;
}
export function Row({ icon, tile, leading, title, subtitle, value, chevron, danger, accent, disabled, selected, pressed, onClick, onMenu }: RowProps) {
  const menu = useContextTrigger((at) => (onMenu ? onMenu(at) : false));
  const body = (
    <>
      {icon && <span className="row-icon" data-tile={tile ? true : undefined} style={tile ? { background: tile } : undefined}><Icon name={icon} size={tile ? 18 : 22} /></span>}
      {leading}
      <span className="row-main">
        <span className="row-title">{title}</span>
        {subtitle && <span className="row-sub">{subtitle}</span>}
      </span>
      {value !== undefined && <span className="row-value">{value}</span>}
      {chevron && <Icon name="right" size={18} className="row-chevron" />}
    </>
  );
  const cls = `row${danger ? " danger" : ""}${accent ? " accent" : ""}`;
  const extra = onMenu ? menu : {};
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} disabled={disabled} aria-pressed={pressed} data-selected={selected || undefined} {...extra}>{body}</button>
  ) : (
    <div className={cls} data-selected={selected || undefined} {...extra}>{body}</div>
  );
}
/** Next to a number, wherever something unread is meant for the person. It keeps its colour in muted chats, as in Telegram. */
export const MentionBadge = () => <span className="badge at" role="img" aria-label={tr`You were mentioned`}><Icon name="at" size={13} stroke={2.6} /></span>;
/** Unread replies in threads. An outline with an icon, so nobody takes it for unread messages in the chat itself. */
export function ThreadBadge({ count, muted, label }: { count: number; muted?: boolean; label?: string }) {
  return <span className="badge thread-badge" data-muted={muted || undefined} role="img" aria-label={label ?? tr`${plural(count, "unread reply", "unread replies")} in threads`}><Icon name="threads" size={13} stroke={2.4} />{count > 99 ? "99+" : count}</span>;
}
/** A row whose value is chosen from a menu. */
export function PickRow({ onPick, ...row }: { onPick: (at: { x: number; y: number }) => void } & Omit<RowProps, "onClick">) {
  return <div onClick={(e) => onPick(anchorOf(e))}><Row {...row} chevron onClick={() => undefined} /></div>;
}
export function ToggleRow({ title, subtitle, checked, onChange, icon, tile }: { title: string; subtitle?: string; checked: boolean; onChange: (v: boolean) => void; icon?: IconName; tile?: string }) {
  return <Row icon={icon} tile={tile} title={title} subtitle={subtitle} value={<Switch checked={checked} onChange={onChange} label={title} />} />;
}

/* ---------- page chrome ---------- */

export function PageHeader({ title, subtitle, onBack, backIcon = "back", actions }: { title: ReactNode; subtitle?: ReactNode; onBack?: () => void; backIcon?: IconName; actions?: ReactNode }) {
  return (
    <header className="page-header" data-tauri-drag-region>
      {onBack && <IconButton icon={backIcon} label={backIcon === "close" ? tr`Close` : tr`Back`} size={26} onClick={onBack} />}
      <div className="page-title" data-tauri-drag-region><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
      <div className="page-actions">{actions}</div>
    </header>
  );
}
export function Spinner({ size = 28 }: { size?: number }) {
  return <span className="spinner" role="status" aria-label={tr`Loading`} style={{ width: size, height: size }} />;
}
export function ProgressRing({ value, size = 48 }: { value: number; size?: number }) {
  const r = size / 2 - 3;
  const c = 2 * Math.PI * r;
  return (
    <svg className="progress-ring" width={size} height={size} role="progressbar" aria-valuenow={Math.round(value * 100)}>
      <circle cx={size / 2} cy={size / 2} r={r} strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0.06, value))} />
    </svg>
  );
}
export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={48} stroke={1.3} />
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}

/* ---------- dialog ---------- */

/**
 * A window in the middle of the screen. On phones it's a sheet as tall as its content, which can be dragged away.
 * `alert` keeps it in the middle there too, for a short question. `locked` means only its own buttons close it.
 */
export function Dialog({ title, children, actions, onClose = closeModal, alert, locked }: { title?: ReactNode; children?: ReactNode; actions?: ReactNode; onClose?: () => void; alert?: boolean; locked?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useEvent(() => locked || onClose());
  useModalFocus(ref, close);
  useSheetDrag(ref, close, !alert && !locked);
  return (
    <div className="dialog-scrim" data-fit={!alert || undefined} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={ref} className="dialog" data-locked={locked || undefined} role="dialog" aria-modal="true" aria-labelledby={title ? id : undefined} tabIndex={-1}>
        {title && <h2 id={id}>{title}</h2>}
        {children}
        {actions && <div className="dialog-actions">{actions}</div>}
      </div>
    </div>
  );
}
