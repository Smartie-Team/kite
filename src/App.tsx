import { tr } from "@/i18n";
import { follow } from "@/ui/follow";
import { Opening } from "./features/chat/enter";
import { useEffect, useRef, useState, type ReactNode, useLayoutEffect } from "react";
import { startActiveAccount } from "./boot";
import { AuthScreen } from "./features/auth/AuthScreen";
import { KiteMark } from "./features/auth/KiteMark";
import { LockScreen } from "./features/auth/LockScreen";
import { CallScreen } from "./features/calls/CallScreen";
import { GroupCallScreen, RingScreen } from "./features/calls/group";
import { ChatView } from "./features/chat/ChatView";
import { ChatList, isUnread } from "./features/chatlist/ChatList";
import { Calls, Contacts } from "./features/chatlist/Contacts";
import { ForwardHost } from "./features/compose/ForwardDialog";
import { PasswordPromptHost, RecoveryKeyHost } from "./features/crypto/Recovery";
import { VerificationHost } from "./features/crypto/Verification";
import { Threads } from "./features/chatlist/Threads";
import { infoKey, InfoPageView } from "./features/info/InfoPanel";
import { openSettings, settingsTrail, SettingsList, SettingsPageView } from "./features/settings/Settings";
import { Viewer } from "./features/viewer/Viewer";
import { startSession, useClientStore } from "./matrix/client";
import { dueReminders, useReminders } from "@/matrix/reminders";
import { useOtherCounts } from "./matrix/counts";
import { useCryptoStore } from "./matrix/crypto";
import { useChats } from "./matrix/rooms";
import { keepWarm } from "./matrix/warm";
import { activeAccount } from "./matrix/session";
import { justRestarted } from "./matrix/recover";
import { appReady, haptic, isTouch } from "./platform";
import { useLocked } from "./lock";
import { useAutoLock, useShortcuts } from "./shortcuts";
import { freezeScroll, goesBack, keepsSideways, sideways, speed, type Sample } from "./ui/gestures";
import { getSettings, setSettings, useSettings, type OptionalTab } from "./settings";
import { useContextTrigger, useEvent, useLayout, usePresence } from "./ui/hooks";
import { Icon, type IconName } from "./ui/Icon";
import { Button, Spinner } from "./ui/kit";
import { MenuHost, ToastHost } from "./ui/Menu";
import { isClaimed, Pager } from "./ui/Pager";
import { away, isAway } from "./ui/away";
import { useTabLens } from "./ui/tabLens";
import { closeModal, openMenu, toast, useUi, type InfoPage, type Tab } from "./ui/store";
import { APP_NAME } from "./config";

export function App() {
  const phase = useClientStore((s) => s.phase);
  const locked = useLocked((s) => s.locked);
  useShortcuts();
  useAutoLock();
  useEffect(() => {
    // Two frames: one to lay the first page out, one to draw it.
    const show = () => requestAnimationFrame(() => requestAnimationFrame(appReady));
    if (locked || !["loading", "starting"].includes(phase)) return void show();
    // Usually the chats are there right away. If not, show that something is happening.
    // After a restart of its own, the last picture of the screen covers for it a little longer.
    const t = setTimeout(show, justRestarted() ? 3000 : 700);
    return () => clearTimeout(t);
  }, [phase, locked]);
  return (
    <>
      {phase === "ready" ? <div className="app-root" inert={locked} hidden={locked}><Main /></div>
        : phase === "signedOut" ? <AuthScreen />
        : !locked && <Startup />}
      {phase === "ready" && !locked && <><Viewer /><ForwardHost /></>}
      <ModalHost locked={locked} />
      {phase === "ready" && !locked && <><RecoveryKeyHost /><VerificationHost /><PasswordPromptHost /></>}
      {phase === "ready" && <><CallScreen /><GroupCallScreen /><RingScreen /></>}
      {locked && phase !== "signedOut" && <LockScreen />}
      <MenuHost />
      <Opening />
      <ToastHost />
    </>
  );
}

/** Shows the open dialog, and keeps it for a moment after closing so it can move away. */
function ModalHost({ locked }: { locked: boolean }) {
  const modal = useUi((s) => s.modal);
  const { value, leaving } = usePresence(modal, 260);
  const client = useClientStore((s) => s.client);
  const shown = useRef({ modal, client, n: 0 });
  if (modal && modal !== shown.current.modal) shown.current = { modal, client, n: shown.current.n + 1 };
  // Another device can sign this one out at any time. What was open for that account goes with it.
  const over = !!shown.current.client && !client;
  useEffect(() => (over ? closeModal() : undefined), [over]);
  if (!value || over || (leaving && locked)) return null;
  return <div key={shown.current.n} className="modal-host" data-leaving={leaving || undefined} inert={leaving}>{value}</div>;
}

function Startup() {
  const { phase, error } = useClientStore();
  if (phase === "locked") {
    return (
      <div className="auth"><main className="auth-card"><KiteMark size={80} /><h1>{tr`${APP_NAME} is open in another tab`}</h1><p>{tr`Only one tab can use your encryption keys at a time.`}</p><Button onClick={() => void startSession(activeAccount()!, { takeOver: true })}>{tr`Use it here`}</Button></main></div>
    );
  }
  if (phase === "error") {
    return <div className="auth"><main className="auth-card"><KiteMark size={80} /><h1>{tr`Couldn't start`}</h1><p>{error}</p><Button onClick={() => void startActiveAccount()}>{tr`Try again`}</Button></main></div>;
  }
  return <div className="auth startup" data-tauri-drag-region><KiteMark size={80} /><Spinner />{error && <p className="muted" role="status">{error}</p>}</div>;
}

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: "contacts", label: tr`Contacts`, icon: "user" },
  { id: "calls", label: tr`Calls`, icon: "phone" },
  { id: "chats", label: tr`Chats`, icon: "chats" },
  { id: "threads", label: tr`Inbox`, icon: "inbox" },
  { id: "settings", label: tr`Settings`, icon: "settings" },
];

/** What iOS does when someone taps the clock. A chat goes back one screen, as its top may be years ago. */
function scrollToTop(): void {
  const page = [...document.querySelectorAll(".screen:not([data-leaving])")].at(-1) ?? document.querySelector(".tab-page:not([data-away])");
  const s = [...(page?.querySelectorAll<HTMLElement>(".timeline, .scroll, .chat-list") ?? [])].find((x) => x.scrollHeight > x.clientHeight + 1 && !isAway(x));
  if (s?.matches(".timeline")) s.scrollBy({ top: -s.clientHeight * 0.9, behavior: "smooth" });
  else s?.scrollTo({ top: 0, behavior: "smooth" });
}

/** Kept as they are while a finger moves them. Drawing every opened page again took four frames, just when one should fly on. */
const PAGES: Record<Tab, ReactNode> = { contacts: <Contacts />, calls: <Calls />, chats: <ChatList />, threads: <Threads />, settings: <SettingsList /> };
const tabPage = (tab: Tab) => PAGES[tab];
/** Every tab that was opened stays, so it is where it was left. */
function TabPages({ tab }: { tab: Tab }) {
  const hidden = useSettings((s) => s.hiddenTabs);
  const ids = TABS.map((t) => t.id).filter((id) => !hidden.includes(id as OptionalTab));
  return <Pager ids={ids} current={tab} onChange={(id) => useUi.setState({ tab: id, settingsPage: null })} page={tabPage} keep all className="tab-body" pageClass="tab-page" />;
}

/** Holding a tab, or a right click, offers to hide it. Chats and Settings always stay. */
function TabButton({ tab, current, onPick, children }: { tab: (typeof TABS)[number]; current: boolean; onPick: () => void; children: ReactNode }) {
  const menu = useContextTrigger((at) => {
    if (tab.id === "chats" || tab.id === "settings") return;
    const id: OptionalTab = tab.id;
    openMenu([{ label: tr`Hide ${tab.label}`, icon: "eye-off", onSelect: () => {
      setSettings({ hiddenTabs: [...getSettings().hiddenTabs.filter((t) => t !== id), id] });
      toast(tr`${tab.label} is hidden. Bring it back in Settings, Appearance.`);
    } }], at);
  });
  return <button type="button" aria-current={current ? "page" : undefined} onClick={onPick} {...menu}>{children}{tab.label}</button>;
}

function TabBar() {
  const tab = useUi((s) => s.tab);
  const hidden = useSettings((s) => s.hiddenTabs);
  // Someone who hides the tab they're on goes to their chats.
  useEffect(() => {
    if (hidden.includes(tab as OptionalTab)) useUi.setState({ tab: "chats" });
  }, [hidden]);
  const unread = useChats((s) => [...s.chats.values()].filter((c) => c.kind !== "space" && !c.archived && !c.muted && isUnread(c)).length);
  const inThreads = useChats((s) => [...s.chats.values()].reduce((n, c) => n + (c.archived ? 0 : c.muted ? c.loudThreads : c.threadUnread), 0));
  const reminders = useReminders((s) => dueReminders(s).length);
  const elsewhere = useOtherCounts((s) => Object.values(s.counts).reduce((a, b) => a + b, 0));
  const needsKey = useCryptoStore((s) => s.status !== "ready" && s.status !== "unknown");
  const pick = (id: Tab) => {
    if (id === tab) scrollToTop();
    else haptic("selection");
    useUi.setState({ tab: id, settingsPage: null, ...(id === "chats" && tab === "chats" ? { folderId: "all" } : {}) });
  };
  const tabs = TABS.filter((t) => !hidden.includes(t.id as OptionalTab));
  const bar = useRef<HTMLElement>(null);
  useTabLens(bar, (i) => tabs[i] && pick(tabs[i].id));
  return (
    <nav ref={bar} className="tab-bar" aria-label={tr`Sections`} style={{ "--n": tabs.length, "--at": tabs.findIndex((t) => t.id === tab) } as React.CSSProperties}>
      <i className="tab-lens" aria-hidden />
      {tabs.map((t) => (
        <TabButton key={t.id} tab={t} current={tab === t.id} onPick={() => pick(t.id)}>
          <span className="tab-icon"><Icon name={t.icon} size={26} />{t.id === "chats" && unread > 0 && <span className="badge">{unread}</span>}{t.id === "threads" && inThreads + reminders > 0 && <span className="badge">{inThreads + reminders}</span>}{t.id === "settings" && (needsKey || elsewhere > 0) && <span className="badge">{needsKey ? "!" : elsewhere}</span>}</span>
        </TabButton>
      ))}
    </nav>
  );
}

function Main() {
  useEffect(keepWarm, []);
  const layout = useLayout();
  const { tab, roomId, info, settingsPage } = useUi();
  const compact = layout === "compact";
  const top = info.at(-1) ?? null;

  if (compact) return <Compact />;
  return (
    <div className="desktop" data-layout={layout} data-info={!!top || undefined}>
      <aside className="sidebar"><div className="tab-body">{tabPage(tab)}</div><TabBar /><Resizer side="sidebar" /></aside>
      <main className="center-pane">
        {tab === "settings" && settingsPage ? <SettingsPageView page={settingsPage} /> : roomId ? <ChatView roomId={roomId} /> : <div className="chat chat-placeholder" data-wallpaper="dawn" data-pattern data-tauri-drag-region><span>{tr`Select a chat to start messaging`}</span></div>}
      </main>
      <InfoColumn page={top} depth={info.length} />
    </div>
  );
}

function InfoColumn({ page, depth }: { page: InfoPage | null; depth: number }) {
  const { value, leaving } = usePresence(page, 260);
  if (!value) return null;
  return <aside className="info-pane" data-leaving={leaving || undefined}><Resizer side="info" /><div className="info-body" key={infoKey(value)}><InfoPageView page={value} root={depth <= 1} /></div></aside>;
}

/** Phone layout: one screen at a time, stacked, with a swipe to the right to go back. */
interface Shown { key: string; node: ReactNode; back: () => void }
function Compact() {
  const { roomId, info, settingsPage, tab } = useUi();
  const ui = useUi.getState();
  const screens: Shown[] = [];
  if (tab === "settings" && settingsPage) settingsTrail(settingsPage).forEach((page, i, all) => screens.push({ key: `s:${page}`, node: <SettingsPageView page={page} />, back: () => openSettings(all[i - 1] ?? null) }));
  if (roomId) screens.push({ key: `r:${roomId}`, node: <ChatView roomId={roomId} onBack={() => ui.openRoom(null)} />, back: () => ui.openRoom(null) });
  info.forEach((p, i) => screens.push({ key: `i:${i}:${infoKey(p)}`, node: <InfoPageView page={p} root={false} />, back: ui.popInfo }));
  const top = screens.at(-1) ?? null;
  // The screen that just closed stays mounted while it slides out over whatever is below.
  const keys = screens.map((s) => s.key).join("\n");
  const [previous, setPrevious] = useState({ keys, screens });
  const [closing, setClosing] = useState<Shown | null>(null);
  /** The screen that came up from below, in place of the one before it. */
  const [risen, setRisen] = useState<string | null>(null);
  // Decided while rendering, not in an effect, so the closing screen is never unmounted in between.
  if (previous.keys !== keys) {
    const gone = previous.screens.at(-1);
    setPrevious({ keys, screens });
    const rises = !!top && ui.rising;
    setRisen(rises ? top.key : null);
    setClosing(gone && (rises || screens.length < previous.screens.length) && !screens.some((s) => s.key === gone.key) ? gone : null);
  }
  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => setClosing(null), risen ? 360 : 280);
    return () => clearTimeout(t);
  }, [closing]);
  // What goes under another screen, or closes, gives up the keyboard. `inert` did that by itself.
  useLayoutEffect(() => {
    const el = document.activeElement as HTMLElement | null;
    if (el && el !== document.body && isAway(el)) el.blur();
  }, [keys]);
  useBackButton(screens.length, () => top?.back());
  useEffect(() => {
    window.addEventListener("statusTap", scrollToTop);
    return () => window.removeEventListener("statusTap", scrollToTop);
  }, []);
  const shown = closing && !screens.some((s) => s.key === closing.key) ? [...screens, closing] : screens;
  return (
    <div className="mobile">
      <div className="mobile-root" {...away(screens.length > 0)} data-under={screens.length > 0 || undefined}><TabPages tab={tab} /><TabBar /></div>
      {shown.map((s) => <Screen key={s.key} leaving={s === closing && (risen ? "up" : true)} rose={s.key === risen} active={s === top} onBack={s.back}>{s.node}</Screen>)}
    </div>
  );
}

/** Lets the browser's back button and gesture close screens in the web app on phones. */
function useBackButton(depth: number, back: () => void): void {
  const last = useRef(0);
  const run = useRef(back);
  run.current = back;
  const ignore = useRef(false);
  useEffect(() => {
    if (depth > last.current) history.pushState({ depth }, "");
    else if (depth < last.current && (history.state as { depth?: number } | null)?.depth) {
      ignore.current = true;
      history.go(depth - last.current);
    }
    last.current = depth;
  }, [depth]);
  useEffect(() => {
    const onPop = () => {
      if (ignore.current) return void (ignore.current = false);
      if (last.current > 0) {
        last.current--;
        run.current();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
}

function Screen({ children, onBack, active, leaving, rose }: { children: ReactNode; onBack: () => void; active: boolean; leaving: boolean | "up"; rose: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const back = useEvent(onBack);
  // Every listener is passive. A single one that isn't makes iOS wait for JavaScript before each scroll.
  useEffect(() => {
    const el = ref.current;
    if (!el || !isTouch || !active) return;
    let drag: { x: number; y: number; dx: number; on: boolean; samples: Sample[]; target: Element } | null = null;
    let timer = 0;
    let width = 1;
    let under: HTMLElement | null = null;
    let thaw = () => undefined as void;
    const transition = (value: string) => {
      for (const s of [el, under]) if (s) s.style.transition = value;
    };
    /** Moves this screen, and the one below it a little, as if it lay further away. */
    const place = (x: number, move = follow) => {
      move(el, `translate3d(${x}px, 0, 0)`);
      if (under) move(under, `translate3d(${-30 * (1 - x / width)}%, 0, 0)`);
    };
    const release = () => {
      for (const s of [el, under]) if (s) s.style.transition = s.style.transform = "";
      thaw();
    };
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0]!;
      const target = e.target as Element;
      drag = e.touches.length === 1 && !timer && (t.clientX < 28 || !keepsSideways(target, el)) ? { x: t.clientX, y: t.clientY, dx: 0, on: false, samples: [], target } : null;
    };
    const onMove = (e: TouchEvent) => {
      if (!drag || useUi.getState().menu) return;
      const t = e.touches[0]!;
      const [dx, dy] = [t.clientX - drag.x, Math.abs(t.clientY - drag.y)];
      if (!drag.on) {
        if (isClaimed(e)) return void (drag = null);
        const intent = sideways(dx, dy);
        if (intent === null) return;
        if (!intent || dx < 0) return void (drag = null);
        drag.on = true;
        drag.x = t.clientX;
        // Measured once. Reading sizes while moving would lay the page out again on every step.
        width = el.offsetWidth;
        under = el.previousElementSibling as HTMLElement | null;
        thaw = freezeScroll(drag.target, el);
        transition("none");
        (document.activeElement as HTMLElement | null)?.blur();
      }
      drag.dx = Math.max(0, t.clientX - drag.x);
      drag.samples.push({ x: t.clientX, t: performance.now() });
      // Now, not in the next frame: movements arrive once per frame, and waiting would leave the screen behind the finger.
      place(drag.dx);
    };
    const onEnd = () => {
      const d = drag;
      drag = null;
      if (!d?.on) return;
      const v = speed(d.samples, performance.now());
      if (!goesBack(d.dx, v, width)) return release();
      const ms = Math.round(Math.min(260, Math.max(120, (width - d.dx) / Math.max(v, 1.4))));
      transition(`transform ${ms}ms cubic-bezier(0.2, 0.8, 0.3, 1)`);
      place(width, (s, to) => (s.style.transform = to));
      timer = window.setTimeout(() => {
        back();
        // By now the screen below is on top, so its resting place is where the swipe left it.
        setTimeout(() => {
          timer = 0;
          if (under) under.style.transition = under.style.transform = "";
          // Still here and in use: going back didn't close it, so it returns.
          if (el.isConnected && !isAway(el)) release();
        }, 60);
      }, ms);
    };
    const onCancel = () => {
      if (drag?.on) release();
      drag = null;
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: true });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onCancel);
    return () => {
      thaw();
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onCancel);
    };
  }, [active]);
  // In the frame in which its animation ends, WebKit put the screen back to where it had come from. So the animation keeps it in
  // its place, and is taken away only after that.
  const arrived = (e: React.AnimationEvent) => {
    if (e.target === ref.current && !leaving) ref.current!.dataset.here = "";
  };
  return <div ref={ref} className="screen" onAnimationEnd={arrived} {...away(!active)} data-leaving={leaving || undefined} data-rose={rose || undefined}>{children}{leaving && <i className="swipe-shield" />}</div>;
}

/** What each side pane may take. The CSS leaves the chat in the middle its share, whatever is asked for here. */
const PANES = {
  sidebar: { label: tr`Resize sidebar`, least: 280, most: () => 480, usual: 360 },
  info: { label: tr`Resize side panel`, least: 320, most: () => innerWidth - 280, usual: 380 },
};
const setPane = (side: keyof typeof PANES, w: number) => {
  const { least, most } = PANES[side];
  const width = Math.round(Math.max(least, Math.min(most(), w)));
  document.documentElement.style.setProperty(`--${side}`, `${width}px`);
  localStorage.setItem(`kite.${side}`, String(width));
};
for (const side of ["sidebar", "info"] as const) {
  const saved = Number(localStorage.getItem(`kite.${side}`));
  if (saved) setPane(side, saved);
}
/** The edge of a pane. Drag it, move it with the arrow keys, or double-click to get the usual width back. */
function Resizer({ side }: { side: keyof typeof PANES }) {
  const width = (e: { currentTarget: HTMLElement }) => e.currentTarget.parentElement!.offsetWidth;
  /** Which way makes it wider. */
  const out = side === "sidebar" ? 1 : -1;
  return (
    <div className="resizer" data-side={side} role="separator" aria-orientation="vertical" aria-label={PANES[side].label} title={tr`Drag to resize`} tabIndex={0}
      onKeyDown={(e) => {
        const step = e.key === "ArrowRight" ? 16 : e.key === "ArrowLeft" ? -16 : 0;
        if (step) (e.preventDefault(), setPane(side, width(e) + step * out));
      }}
      onDoubleClick={() => setPane(side, PANES[side].usual)}
      onPointerDown={(e) => (e.preventDefault(), e.currentTarget.setPointerCapture(e.pointerId))}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const box = e.currentTarget.parentElement!.getBoundingClientRect();
        setPane(side, side === "sidebar" ? e.clientX - box.left : box.right - e.clientX);
      }} />
  );
}
