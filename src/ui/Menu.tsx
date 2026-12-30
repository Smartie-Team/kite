import { tr } from "@/i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { haptic, isTouch } from "@/platform";
import { Icon, type IconName } from "./Icon";
import { usePresence } from "./hooks";
import { Lifted } from "./Lifted";
import { closeMenu, useUi, type MenuItem } from "./store";

export function MenuList({ items, onMore, onBack }: { items: MenuItem[]; onMore?: (items: MenuItem[]) => void; onBack?: () => void }) {
  return (
    <div className="menu" role="menu" tabIndex={-1}>
      {onBack && <button type="button" role="menuitem" className="menu-back" onClick={onBack}><Icon name="back" size={20} /><span>{tr`Back`}</span></button>}
      {items.map((it) => (
        <button key={it.label} type="button" role="menuitem" className={it.danger ? "danger" : ""} data-separator={it.separator || undefined} disabled={it.disabled} onClick={() => { if (it.more) return onMore?.(it.more); closeMenu(); it.onSelect(); }}>
          {it.icon && <Icon name={it.icon as IconName} size={20} />}
          <span>{it.label}</span>
          {it.checked && <Icon name="check" size={18} />}
        </button>
      ))}
    </div>
  );
}

/**
 * The tap that closes a menu does nothing else. iOS can still send a click for it, and looks for what's under the finger
 * only then, when the menu is out of the way. It comes without a touch of its own, so the next touch ends the wait.
 */
function dropClick(): void {
  const done = () => {
    clearTimeout(timer);
    window.removeEventListener("click", drop, true);
    window.removeEventListener("touchstart", done, true);
  };
  const drop = (e: MouseEvent) => {
    if (!e.isTrusted) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    done();
  };
  const timer = setTimeout(done, 500);
  window.addEventListener("click", drop, true);
  window.addEventListener("touchstart", done, { capture: true, passive: true });
}

export function MenuHost() {
  const open = useUi((s) => s.menu);
  const { value, leaving } = usePresence(open, 220);
  // With a mouse, menus go at once.
  const menu = open ?? (value?.lift || isTouch ? value : null);
  const ref = useRef<HTMLDivElement>(null);
  // Set once something is pressed after the menu opened. iOS can turn letting go of a long press into a click on
  // whatever is under the finger by then, and that must not count.
  const pressed = useRef(false);
  const stray = (e: React.MouseEvent) => isTouch && !pressed.current && e.detail > 0;
  const [pos, setPos] = useState<{ left: number; top: number; origin: string } | null>(null);

  const [more, setMore] = useState<MenuItem[] | null>(null);
  useLayoutEffect(() => setMore(null), [menu]);
  useLayoutEffect(() => {
    if (!menu || menu.lift || !ref.current) return setPos(null);
    const { offsetWidth: w, offsetHeight: h } = ref.current;
    const pad = 8;
    const top0 = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--sat")) || 0;
    const left = Math.max(pad, Math.min(menu.x, innerWidth - w - pad));
    if (menu.from && isTouch) {
      // Away from the nearest edges of the screen.
      const b = menu.from;
      const top = Math.max(pad + top0, b.top < innerHeight / 2 ? b.top : b.bottom - h);
      const side = Math.max(pad, Math.min(b.left < innerWidth / 2 ? b.left : b.right - w, innerWidth - w - pad));
      return setPos({ left: side, top, origin: `${b.left + b.width / 2 - side}px ${b.top + b.height / 2 - top}px` });
    }
    const below = menu.y + h + pad <= innerHeight;
    const top = Math.max(pad + top0, below ? menu.y : Math.min(menu.y - h, innerHeight - h - pad));
    setPos({ left, top, origin: `${menu.x - left}px ${below ? 0 : h}px` });
    // Taking the focus from a text field would close the keyboard, and the button the menu belongs to would slide away.
    if (!isTouch || !document.activeElement?.matches("textarea, input")) ref.current.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
  }, [menu, more]);

  useEffect(() => {
    if (!open) return;
    pressed.current = false;
    document.documentElement.toggleAttribute("data-menu", true);
    haptic("medium");
    const before = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      const items = [...(ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)") ?? [])];
      const i = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === "Escape") closeMenu();
      else if (e.key === "ArrowDown") items[(i + 1) % items.length]?.focus();
      else if (e.key === "ArrowUp") items[(i - 1 + items.length) % items.length]?.focus();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", closeMenu);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", closeMenu);
      document.documentElement.removeAttribute("data-menu");
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [open]);

  if (!menu) return null;
  // The box around a preview and its menu is as wide as the wider one, and the empty part of it is outside as well.
  const isOutside = (e: React.SyntheticEvent) => e.target === e.currentTarget || e.target === ref.current;
  const dismiss = () => {
    if (isTouch) dropClick();
    closeMenu();
  };
  return (
    <div className="menu-scrim" inert={leaving && !open} onPointerDownCapture={() => (pressed.current = true)} onClickCapture={(e) => stray(e) && (e.preventDefault(), e.stopPropagation())} onMouseDown={(e) => isOutside(e) && !stray(e) && dismiss()}
      // iOS moves the click of a tap to the nearest button, which is one in the menu. The touch itself stays where it was.
      onTouchEnd={(e) => isOutside(e) && (e.preventDefault(), dismiss())} onContextMenu={(e) => (e.preventDefault(), !isTouch && closeMenu())}>
      {menu.lift ? <div ref={ref}><Lifted menu={menu} el={menu.lift} leaving={leaving && !open} /></div> : <>
      {isTouch && menu.header && <div className="lifted-blur" />}
      <div ref={ref} className="menu-wrap" data-leaving={(leaving && !open) || undefined} style={pos ? { left: pos.left, top: pos.top, transformOrigin: pos.origin } : { visibility: "hidden" }}>
        {menu.header}
        {menu.items.length > 0 && <MenuList key={more ? "more" : "first"} items={more ?? menu.items} onMore={setMore} onBack={more ? () => setMore(null) : undefined} />}
      </div>
      </>}
    </div>
  );
}

export function ToastHost() {
  const toasts = useUi((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="toast">
          <span>{t.text}</span>
          {t.action && <button type="button" onClick={t.action.run}>{t.action.label}</button>}
        </div>
      ))}
    </div>
  );
}
