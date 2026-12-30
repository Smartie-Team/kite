import { tr } from "@/i18n";
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { useEvent, useModalFocus } from "./hooks";
import { IconButton } from "./kit";
import { useSheetDrag } from "./sheetDrag";
import { closeModal } from "./store";

/** Where a flow is, and which way it last moved, so its pages slide the right way. */
export function useSteps<T extends string>(first: T) {
  const [path, setPath] = useState<{ steps: T[]; dir?: "push" | "pop" }>({ steps: [first] });
  const go = useCallback((s: T) => setPath((p) => ({ steps: [...p.steps, s], dir: "push" })), []);
  const back = useCallback(() => setPath((p) => (p.steps.length > 1 ? { steps: p.steps.slice(0, -1), dir: "pop" } : p)), []);
  return { step: path.steps.at(-1)!, dir: path.dir, go, back, first: path.steps.length === 1 };
}

const Close = createContext<() => void>(closeModal);

/**
 * A tall sheet on phones, a window in the middle of the screen elsewhere. It reaches the bottom of the screen and only
 * its content makes room for the keyboard, so it stays still while the keyboard moves. Drag it down to close it.
 */
export function Sheet({ children, onClose = closeModal, dir }: { children: ReactNode; onClose?: () => void; dir?: "push" | "pop" }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useEvent(onClose);
  useModalFocus(ref, close);
  useSheetDrag(ref, close);
  return (
    <Close.Provider value={close}>
      <div className="dialog-scrim" data-sheet onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div ref={ref} className="dialog sheet" data-dir={dir} role="dialog" aria-modal="true" aria-labelledby="sheet-title" tabIndex={-1}>{children}</div>
      </div>
    </Close.Provider>
  );
}

/** One page of a sheet. `top` stays put above the content, for a search field, and `foot` below it, right above the keyboard. Give each step its own key. */
export function SheetPage({ title, onBack, action, top, foot, children }: { title: ReactNode; onBack?: () => void; action?: ReactNode; top?: ReactNode; foot?: ReactNode; children: ReactNode }) {
  const close = useContext(Close);
  return (
    <div className="sheet-page">
      <header className="sheet-head">
        <IconButton icon={onBack ? "back" : "close"} label={onBack ? tr`Back` : tr`Close`} size={onBack ? 26 : 22} onClick={onBack ?? close} />
        <h2 id="sheet-title">{title}</h2>
        <div className="sheet-action">{action}</div>
      </header>
      {top && <div className="sheet-top">{top}</div>}
      <div className="sheet-body">{children}</div>
      {foot && <div className="sheet-foot">{foot}</div>}
    </div>
  );
}
