import { tr } from "@/i18n";
import { EventType, type MatrixEvent, type Room } from "matrix-js-sdk";
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { flushSync } from "react-dom";
import { getClient, useClient } from "@/matrix/client";
import { captionOf, memberName, plainBody, summarize, truncate } from "@/matrix/events";
import { isGallery } from "@/matrix/gallery";
import { parseMatrixLink } from "@/matrix/links";
import type { CustomEmoji, Mention } from "@/matrix/format";
import { useRoomTick } from "@/matrix/hub";
import { canSchedule, editMessage, scheduleText, sendAttachments, sendSticker, sendText, type Attachment } from "@/matrix/messages";
import { holdRestart } from "@/matrix/recover";
import { availablePacks, toggleSavedGif } from "@/matrix/stickers";
import { haptic, isApple, isTouch, pickFiles, picksFiles, type FileSource } from "@/platform";
import { draftLeft, onDraftFromElsewhere } from "@/matrix/draftSync";
import { draftKeyOf, setDraft, useDrafts } from "@/drafts";
import { getSettings, useSettings } from "@/settings";
import { playSent } from "@/sounds";
import { confirmDialog } from "@/ui/confirm";
import { useAsync, liftToRun, useContextTrigger, useEvent, usePresence } from "@/ui/hooks";
import { changeEnd, TextHistory } from "@/ui/textHistory";
import { Icon, type IconName } from "@/ui/Icon";
import { Avatar, IconButton } from "@/ui/kit";
import { duration } from "@/ui/time";
import { wordsToText } from "@/speech/protocol";
import { takeOff } from "./flight";
import { attempt, openMenu, openMenuFrom, openModal, toast, type MenuItem } from "@/ui/store";
import { AttachSheet } from "../attach/AttachSheet";
import { AttachDialog, LocationDialog, PollDialog, ScheduleDialog } from "./AttachDialog";
import { ExpressionPanel, loadEmoji, searchEmoji } from "./EmojiPanel";
import { HOLD, canRecord, RecorderBar, type RecorderHandle } from "./Recorder";

export interface ComposerHandle {
  focus(): void;
  /** Puts part of a message above what is being written, as a quote. */
  quote(text: string): void;
  addFiles(files: File[]): void;
}
interface Props {
  room: Room;
  threadId: string | null;
  replyTo: MatrixEvent | null;
  editing: MatrixEvent | null;
  clearContext: () => void;
  onSent: () => void;
  editLast: () => void;
  /** Moves the reply to the message above (-1) or below (1). */
  stepReply: (delta: -1 | 1) => void;
  showScheduled?: () => void;
  ref?: Ref<ComposerHandle>;
}

interface Suggestion {
  key: string;
  label: string;
  detail?: string;
  leading: React.ReactNode;
  apply: () => void;
}

const FORMATS: { icon: IconName; label: string; wrap: string; key?: string }[] = [
  { icon: "bold", label: tr`Bold`, wrap: "**", key: "b" },
  { icon: "italic", label: tr`Italic`, wrap: "*", key: "i" },
  { icon: "strike", label: tr`Strikethrough`, wrap: "~~" },
  { icon: "code", label: tr`Monospace`, wrap: "`" },
  { icon: "eye-off", label: tr`Spoiler`, wrap: "||" },
];

export function Composer({ room, threadId, replyTo, editing, clearContext, onSent, editLast, stepReply, showScheduled, ref }: Props) {
  const client = useClient();
  useRoomTick(room.roomId);
  const draftKey = draftKeyOf(room.myUserId, room.roomId, threadId);
  const [text, setText] = useState(() => useDrafts.getState().drafts[draftKey] ?? "");
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [customEmoji, setCustomEmoji] = useState<CustomEmoji[]>([]);
  const [panel, setPanel] = useState(false);
  const [recording, setRecording] = useState<"voice" | "round" | null>(null);
  const [recordMode, setRecordMode] = useState<"voice" | "round">("voice");
  /** A recording waiting to go out together with the text. */
  const [voice, setVoice] = useState<Attachment | null>(null);
  const [caret, setCaret] = useState(0);
  const [selecting, setSelecting] = useState(false);
  /** On phones, a longer text gets the whole width and the buttons move below it. */
  const [tall, setTall] = useState(false);
  /** Writing fills the screen. */
  const [full, setFull] = useState(false);
  const [choice, setChoice] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  /** How much room the whole composer has, and how often that has changed. */
  const width = useRef(0);
  const [resized, setResized] = useState(0);
  /** The text and the width that last moved the buttons. */
  const movedFor = useRef("");
  const filePicker = useRef<HTMLInputElement>(null);
  const photoPicker = useRef<HTMLInputElement>(null);
  const sendWithEnter = useSettings((s) => s.sendWithEnter);
  const { data: schedulable } = useAsync(canSchedule, []);
  const { data: emojiData } = useAsync(loadEmoji, []);
  const target = { roomId: room.roomId, threadId, replyTo };

  /* ----- text and drafts ----- */

  const beforeEdit = useRef<string | null>(null);
  useEffect(() => {
    if (editing) {
      beforeEdit.current ??= text;
      const c = editing.getContent();
      const isMedia = !!c.url || !!c.file || isGallery(c);
      const nameOf = (id: string) => memberName(room, id);
      setText(isMedia && !captionOf(c) ? "" : plainEditable(c, nameOf));
      setMentions(peopleInText(c).map((userId) => ({ userId, name: nameOf(userId) })));
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(1e6, 1e6);
      });
    } else if (beforeEdit.current !== null) {
      setText(beforeEdit.current);
      beforeEdit.current = null;
    }
  }, [editing]);
  useEffect(() => {
    if (!editing) setDraft(draftKey, text);
  }, [text, draftKey, editing]);
  useEffect(() => {
    const off = onDraftFromElsewhere((key, now) => {
      if (key !== draftKey) return;
      if (beforeEdit.current !== null) beforeEdit.current = now;
      else setText(now);
    });
    return () => (off(), draftLeft());
  }, [draftKey]);
  useEffect(() => setFull(false), [editing]);
  useEffect(() => {
    if (replyTo) input.current?.focus();
  }, [replyTo]);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    const from = el.offsetHeight;
    el.style.transition = "none";
    if (full) return void Object.assign(el.style, { height: "", overflowY: "auto" });
    const keyboard = parseInt(document.documentElement.style.getPropertyValue("--kb")) || 0;
    const most = isTouch ? (innerHeight - keyboard) * 0.42 : innerHeight * 0.4;
    el.style.height = "0";
    const lines = Math.round((el.scrollHeight - 18) / 22);
    // The width changes with it, and so do the lines. The gap between the two numbers mostly keeps it from going back and
    // forth. Where the field is very narrow it can't, so the same text moves the buttons only once.
    const now = `${width.current} ${text}`;
    if (isTouch && movedFor.current !== now && (tall ? !text || lines < 2 : text && lines > 3)) {
      movedFor.current = now;
      setTall(!tall);
    }
    const to = Math.min(el.scrollHeight, most);
    el.style.overflowY = to < most ? "hidden" : "auto";
    // Lines come and go smoothly. After sending, the field is empty at once: the message takes over from there.
    if (text && drawn.current && Math.abs(from - to) > 1) {
      el.style.height = `${from}px`;
      void el.offsetHeight;
      el.style.transition = "";
    }
    el.style.height = `${to}px`;
    drawn.current = true;
  }, [text, recording, tall, full, resized]);
  useEffect(() => {
    const el = root.current!;
    width.current = el.clientWidth;
    const o = new ResizeObserver(() => {
      if (!el.clientWidth || el.clientWidth === width.current) return;
      width.current = el.clientWidth;
      setResized((n) => n + 1);
    });
    o.observe(el);
    return () => o.disconnect();
  }, []);
  useEffect(() => {
    if (!isTouch) input.current?.focus({ preventScroll: true });
  }, []);

  const drawn = useRef(false);
  if (recording) drawn.current = false;

  const typing = useRef(0);
  const announceTyping = (on: boolean) => {
    if (!getSettings().sendTyping) return;
    if (on && Date.now() - typing.current < 4_000) return;
    if (!on && !typing.current) return;
    typing.current = on ? Date.now() : 0;
    void client.sendTyping(room.roomId, on, 6_000).catch(() => undefined);
  };
  useEffect(() => () => announceTyping(false), []);

  /** Changes the text and the selection in one go. Moving the cursor a frame later scrambles fast typing. */
  const edit = (next: string, start: number, end = start) => {
    flushSync(() => (setText(next), setCaret(end)));
    input.current?.focus();
    input.current?.setSelectionRange(start, end);
  };
  const insert = (s: string) => {
    const el = input.current;
    const at = el && document.activeElement === el ? [el.selectionStart, el.selectionEnd] : [caret, caret];
    const next = text.slice(0, at[0]) + s + text.slice(at[1]);
    const pos = at[0]! + s.length;
    // Emoji picked from the panel must not bring up the keyboard on phones.
    if (document.activeElement === el) return edit(next, pos);
    setText(next);
    setCaret(pos);
  };
  const past = useRef<TextHistory>(null);
  if (!full) past.current = null;
  else (past.current ??= new TextHistory(text)).note(text, performance.now());
  const travel = (way: "undo" | "redo") => {
    const next = past.current?.[way]() ?? text;
    if (next !== text) edit(next, changeEnd(text, next));
  };
  const wrapSelection = (mark: string) => {
    const el = input.current;
    if (!el) return;
    const [a, b] = [el.selectionStart, el.selectionEnd];
    const inner = text.slice(a, b);
    const wrapped = inner.startsWith(mark) && inner.endsWith(mark) && inner.length > mark.length * 2;
    const replaced = wrapped ? inner.slice(mark.length, -mark.length) : mark + inner + mark;
    const next = text.slice(0, a) + replaced + text.slice(b);
    if (inner) edit(next, a, a + replaced.length);
    else edit(next, a + mark.length);
  };

  /* ----- suggestions: @people and :emoji ----- */

  const token = useMemo(() => /(?:^|\s)([@:][^\s@:]{0,30})$/.exec(text.slice(0, caret))?.[1] ?? null, [text, caret]);
  const suggestions = useMemo<Suggestion[]>(() => {
    if (!token || token === dismissed) return [];
    const q = token.slice(1).toLowerCase();
    const replaceToken = (s: string) => {
      const start = caret - token.length;
      edit(text.slice(0, start) + s + text.slice(caret), start + s.length);
    };
    if (token.startsWith("@")) {
      const people = [...room.getJoinedMembers(), ...room.getMembersWithMembership("invite")]
        .filter((m) => m.userId !== client.getUserId() && (m.rawDisplayName.toLowerCase().includes(q) || m.userId.slice(1).toLowerCase().startsWith(q)))
        .sort((a, b) => (b.user?.lastPresenceTs ?? 0) - (a.user?.lastPresenceTs ?? 0) || a.rawDisplayName.localeCompare(b.rawDisplayName))
        .slice(0, 8)
        .map((m): Suggestion => ({
          key: m.userId, label: m.rawDisplayName, detail: m.userId,
          leading: <Avatar id={m.userId} name={m.rawDisplayName} mxc={m.getMxcAvatarUrl()} size={32} />,
          apply: () => {
            setMentions((s) => [...s.filter((x) => x.userId !== m.userId), { userId: m.userId, name: m.rawDisplayName }]);
            replaceToken(`@${m.rawDisplayName} `);
          },
        }));
      if ("room".startsWith(q) && room.currentState.mayTriggerNotifOfType("room", client.getSafeUserId())) {
        people.push({ key: "@room", label: "@room", detail: tr`Notify everyone`, leading: <span className="row-icon"><Icon name="users" /></span>, apply: () => replaceToken("@room ") });
      }
      return people;
    }
    if (q.length < 2) return [];
    const custom = availablePacks(client, room).flatMap((p) => p.images).filter((i) => i.emoji && i.shortcode.toLowerCase().includes(q)).slice(0, 4)
      .map((i): Suggestion => ({ key: i.mxc, label: `:${i.shortcode}:`, leading: <Avatar id={i.mxc} name={i.shortcode} mxc={i.mxc} size={26} />, apply: () => (setCustomEmoji((s) => [...s, { shortcode: i.shortcode, mxc: i.mxc }]), replaceToken(`:${i.shortcode}: `)) }));
    return [...custom, ...searchEmoji(emojiData ?? [], q, 8).map((e): Suggestion => ({ key: e.char, label: `:${e.codes[0] ?? e.label}:`, leading: <span className="emoji suggest-emoji">{e.char}</span>, apply: () => replaceToken(`${e.char} `) }))];
  }, [token, dismissed, emojiData, text, caret]);
  useEffect(() => setChoice(0), [token]);

  /* ----- sending ----- */

  const reset = () => {
    setFull(false);
    setText("");
    setMentions([]);
    setCustomEmoji([]);
    setCaret(0);
    setDraft(draftKey, "");
    announceTyping(false);
  };
  const submit = useEvent(() => {
    const value = text;
    if (editing) {
      const ev = editing;
      const isMedia = !!ev.getContent().url || !!ev.getContent().file || isGallery(ev.getContent());
      if (!value.trim() && !isMedia) return;
      clearContext();
      return attempt(() => editMessage(ev, value, mentions, customEmoji));
    }
    if (voice) {
      const a = voice;
      setVoice(null);
      reset();
      clearContext();
      onSent();
      haptic("light");
      return void sendAttachments([a], value, { ...target, mentions, emoji: customEmoji });
    }
    if (!value.trim()) return;
    if (!full) takeOff(input.current);
    reset();
    clearContext();
    onSent();
    haptic("light");
    if (getSettings().notifySound && !isTouch) playSent();
    // Failures show on the message itself, with a retry button.
    void sendText(value, { ...target, mentions, emoji: customEmoji }).catch((e) => console.warn("Send failed", e));
  });
  const sendSpoken = (value: string) => {
    clearContext();
    onSent();
    void sendText(value, { ...target, mentions: [], emoji: [] }).catch((e) => console.warn("Send failed", e));
  };
  const addFiles = useEvent((files: File[], asFiles?: boolean) => {
    if (!files.length) return;
    openModal(<AttachDialog schedulable={!!schedulable} files={files} asFiles={asFiles} target={target} initialCaption={text} mentions={mentions} onSent={() => (reset(), clearContext(), onSent())} />);
  });
  const quote = useEvent((part: string) => {
    const lines = part.split("\n").map((l) => `> ${l}`).join("\n");
    const next = `${lines}\n\n${text}`;
    edit(next, next.length);
  });
  // It exists nowhere else yet.
  useEffect(() => (voice ? holdRestart(() => true) : undefined), [voice]);
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus(), quote, addFiles }), []);

  const schedule = () => {
    if (!text.trim()) return toast(tr`Write a message first`);
    openModal(<ScheduleDialog onPick={async (at) => {
      await scheduleText(text, { ...target, mentions, emoji: customEmoji }, at);
      reset();
      clearContext();
    }} />);
  };
  const sendMenu = useContextTrigger((at) => {
    // A recording would be left behind.
    if (!text.trim() || editing || voice || !schedulable) return false;
    openMenu([{ label: tr`Schedule message`, icon: "clock", onSelect: schedule }], { x: at.x - 180, y: at.y - 60 });
  });

  const sendTouch = {
    ...sendMenu,
    onTouchEnd: (e: React.TouchEvent) => {
      sendMenu.onTouchEnd(e);
      if (hasText) liftToRun(e, submit);
    },
  };

  const pick = (source: FileSource) => attempt(async () => {
    addFiles(await pickFiles(source, { multiple: true, video: true, onWait: () => toast(tr`Getting your files…`) }), source === "files");
  });
  const attachMenu = (e: React.MouseEvent) => {
    const addVoice = () => (setHeldRecording(false), setRecording("voice"));
    const location = () => openModal(<LocationDialog target={target} canShareLive={!!room.currentState.maySendStateEvent("org.matrix.msc3672.beacon_info", client.getSafeUserId())} />);
    const poll = () => openModal(<PollDialog target={target} />);
    const canAddVoice = !!text.trim() && !voice && canRecord();
    if (picksFiles) {
      input.current?.blur();
      return openModal(<AttachSheet schedulable={!!schedulable} target={target} initialCaption={text} mentions={mentions} onPick={pick} onSent={() => (reset(), clearContext(), onSent())} tabs={[
        { icon: "pinmap", label: tr`Location`, run: location },
        { icon: "poll", label: tr`Poll`, run: poll },
        ...(canAddVoice ? [{ icon: "mic" as const, label: tr`Voice`, run: addVoice }] : []),
        ...(showScheduled && schedulable ? [{ icon: "clock" as const, label: tr`Scheduled`, run: showScheduled }] : []),
      ]} />);
    }
    const items: MenuItem[] = [
      ...(canAddVoice ? [{ label: tr`Add your voice`, icon: "mic" as const, onSelect: addVoice }] : []),
      { label: tr`Photo or video`, icon: "image", onSelect: () => photoPicker.current?.click() },
      { label: tr`File`, icon: "file", onSelect: () => filePicker.current?.click() },
      { label: tr`Location`, icon: "pinmap", onSelect: location },
      { label: tr`Poll`, icon: "poll", onSelect: poll },
    ];
    if (showScheduled && schedulable) items.push({ label: tr`Scheduled messages`, icon: "clock", separator: true, onSelect: showScheduled });
    openMenuFrom(e.currentTarget, items);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = isApple ? e.metaKey : e.ctrlKey;
    if (suggestions.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        return setChoice((c) => (c + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        return suggestions[choice]?.apply();
      }
      if (e.key === "Escape") {
        e.stopPropagation();
        return setDismissed(token);
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.altKey && !isTouch && (sendWithEnter || mod)) {
      e.preventDefault();
      submit();
    } else if (e.key === "Escape" && (editing || replyTo)) {
      e.stopPropagation();
      clearContext();
    } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && mod && !editing) {
      if (e.key === "ArrowDown" && !replyTo) return;
      e.preventDefault();
      stepReply(e.key === "ArrowUp" ? -1 : 1);
    } else if (e.key === "ArrowUp" && !text && !editing && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      editLast();
    } else if (mod) {
      const f = FORMATS.find((x) => x.key === e.key.toLowerCase());
      if (f) {
        e.preventDefault();
        wrapSelection(f.wrap);
      }
    }
  };
  const onPaste = (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    if (!files.length) return;
    e.preventDefault();
    addFiles(files);
  };
  const syncCaret = () => {
    const el = input.current;
    if (!el) return;
    setCaret(el.selectionStart);
    setSelecting(el.selectionStart !== el.selectionEnd);
  };
  useEffect(() => {
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setPanel(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [panel]);
  const togglePanel = () => {
    if (isTouch) input.current?.blur();
    setPanel(!panel);
  };

  const recorder = useRef<RecorderHandle>(null);
  const recorded = useRef(false);
  useEffect(() => {
    if (!recording) return void (recorded.current && !isTouch && input.current?.focus({ preventScroll: true }));
    recorded.current = true;
    setFull(false);
    // The keyboard may still be up. What it types would disappear behind the recorder.
    const el = input.current;
    const ignore = (e: Event) => e.preventDefault();
    el?.addEventListener("beforeinput", ignore);
    return () => el?.removeEventListener("beforeinput", ignore);
  }, [recording]);
  const [heldRecording, setHeldRecording] = useState(false);
  /** Hold to record and let go to send. Left cancels, up locks. A tap switches between voice and video. */
  const holdMic = (e: React.TouchEvent) => {
    const el = e.currentTarget as HTMLElement;
    const from = e.touches[0]!;
    const [x, y] = [from.clientX, from.clientY];
    let left = 0;
    let recordingNow = false;
    let settled = false;
    // On the button itself: the recorder lies over it while the finger is still down.
    const done = () => {
      ignore();
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", lost);
    };
    /** The rest of this touch does nothing. Its end is still waited for, or it would count as a click on the button. */
    const ignore = () => {
      settled = true;
      clearTimeout(timer);
      el.removeEventListener("touchmove", move);
    };
    const timer = setTimeout(() => {
      recordingNow = true;
      haptic("medium");
      // On screen at once. A quick finger locks or lets go before the next frame, and the recorder has to hear about it.
      flushSync(() => (setHeldRecording(true), setRecording(recordMode)));
    }, HOLD.start);
    const lock = () => (ignore(), haptic("medium"), recorder.current?.lock());
    const move = (ev: TouchEvent) => {
      const t = ev.touches[0]!;
      if (!recordingNow) return;
      left = Math.max(0, x - t.clientX);
      const up = Math.max(0, y - t.clientY);
      // Whichever way the finger mostly goes counts.
      if (left > up && left > HOLD.cancel) return void (ignore(), haptic("medium"), recorder.current?.finish("cancel"));
      if (up > left && up > HOLD.lock) return void lock();
      recorder.current?.slide(left > up ? left : 0, up > left ? up : 0);
    };
    const end = (ev: TouchEvent) => {
      ev.preventDefault(); // No click after this.
      const already = settled;
      done();
      if (already) return;
      if (recordingNow) return recorder.current?.finish(left > HOLD.letGoCancel ? "cancel" : "send");
      const next = recordMode === "voice" ? "round" : "voice";
      haptic("selection");
      setRecordMode(next);
      toast(next === "voice" ? tr`Hold to record a voice message` : tr`Hold to record a video message`);
    };
    // Something took the touch away, such as the question about the microphone. Keep recording without it.
    const lost = () => (recordingNow && !settled && lock(), done());
    el.addEventListener("touchmove", move, { passive: true });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", lost);
  };

  const context = editing ?? replyTo;
  const shown = usePresence(context, 170);
  const hasText = !!text.trim() || !!editing || !!voice;
  return (
    <div ref={root} className="composer" data-panel={panel || undefined} data-full={full || undefined} data-recording={!!recording || undefined}>
      {full && (
        <div className="composer-head">
          <IconButton icon="minimize" label={tr`Smaller text field`} onMouseDown={(e) => e.preventDefault()} onClick={() => setFull(false)} />
          <b>{editing ? tr`Edit message` : threadId ? tr`Reply` : tr`Message`}</b>
          <IconButton icon="undo" label={tr`Undo`} disabled={!past.current?.canUndo} onMouseDown={(e) => e.preventDefault()} onClick={() => travel("undo")} />
          <IconButton icon="redo" label={tr`Redo`} disabled={!past.current?.canRedo} onMouseDown={(e) => e.preventDefault()} onClick={() => travel("redo")} />
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="suggestions" role="listbox" aria-label={tr`Suggestions`}>
          {suggestions.map((s, i) => (
            <button key={s.key} type="button" role="option" aria-selected={i === choice} onMouseDown={(e) => e.preventDefault()} onClick={s.apply}>
              {s.leading}<b>{s.label}</b>{s.detail && <span>{s.detail}</span>}
            </button>
          ))}
        </div>
      )}
      {recording && (
        <RecorderBar ref={recorder} held={heldRecording} mode={recording} title={room.name} forText={!!text.trim()} onText={(spoken) => (setRecording(null), sendSpoken(spoken))} onEdit={(spoken, a) => (setRecording(null), setVoice(a), setText(spoken), setCaret(spoken.length), requestAnimationFrame(() => input.current?.focus()))} onCancel={() => setRecording(null)} onError={toast} onDone={(a) => {
          setRecording(null);
          // There was a text already: it goes out with the voice once both are ready.
          if (text.trim()) return setVoice(a);
          clearContext();
          onSent();
          void sendAttachments([a], wordsToText(a.words ?? []), target);
        }} />
      )}
      {/* It stays under the recorder. Taking the text field away would take the keyboard with it, and move everything twice. */}
      <div className="composer-row" data-tall={tall || full || undefined} inert={!!recording && !isTouch} aria-hidden={!!recording || undefined}>
        <button type="button" className="round-btn attach-btn" aria-label={tr`Attach`} title={tr`Attach`} data-off={!!editing || undefined} inert={!!editing} onClick={attachMenu}><Icon name="attach" size={24} /></button>
        <div className="composer-box">
          {shown.value && (
            <div className="composer-extra" data-leaving={shown.leaving || undefined} inert={shown.leaving}><div className="composer-context">
              <Icon name={editing ? "edit" : "reply"} size={20} />
              <span><b>{editing ? tr`Edit message` : tr`Reply to ${memberName(room, shown.value.getSender())}`}</b><span>{truncate(summarize(shown.value, room), 100)}</span></span>
              <IconButton icon="close" size={20} label={editing ? tr`Cancel editing` : tr`Cancel reply`} onClick={clearContext} />
            </div></div>
          )}
          {voice && (
            <div className="composer-extra"><div className="composer-context">
              <Icon name="mic" size={20} />
              <span><b>{tr`Voice message`}</b><span>{tr`${duration(voice.durationMs ?? 0)}, sent together with the text`}</span></span>
              <IconButton icon="close" size={20} label={tr`Remove the recording`} onClick={() => setVoice(null)} />
            </div></div>
          )}
          {selecting && !isTouch && (
            <div className="format-bar" role="toolbar" aria-label={tr`Formatting`} onMouseDown={(e) => e.preventDefault()}>
              {FORMATS.map((f) => <IconButton key={f.label} icon={f.icon} size={17} label={f.label} onClick={() => wrapSelection(f.wrap)} />)}
            </div>
          )}
          <div className="composer-input">
            <textarea ref={input} rows={1} value={text} dir="auto" placeholder={editing ? tr`Edit message` : threadId ? tr`Reply` : tr`Message`} aria-label={tr`Message`} enterKeyHint={isTouch ? "enter" : "send"}
              onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); setDismissed(null); if (e.target.value) announceTyping(true); }}
              onKeyDown={onKeyDown} onPaste={onPaste} onSelect={syncCaret} onFocus={() => isTouch && setPanel(false)} onBlur={() => setSelecting(false)} />
            {full && <div className="composer-formats" role="toolbar" aria-label={tr`Formatting`} onMouseDown={(e) => e.preventDefault()}>{FORMATS.map((f) => <IconButton key={f.label} icon={f.icon} size={20} label={f.label} onClick={() => wrapSelection(f.wrap)} />)}</div>}
            {tall && !full && <button type="button" className="icon-btn expand-btn" aria-label={tr`Write on the whole screen`} onMouseDown={(e) => e.preventDefault()} onClick={() => (setFull(true), haptic("light"))}><Icon name="maximize" size={20} /></button>}
            <button type="button" className="icon-btn" aria-label={tr`Emoji, stickers and GIFs`} title={tr`Emoji, stickers and GIFs`} aria-expanded={panel} onClick={() => (panel && isTouch ? (setPanel(false), input.current?.focus()) : togglePanel())}><span key={String(panel && isTouch)} className="swap"><Icon name={panel && isTouch ? "keyboard" : "smile"} /></span></button>
            <button type="button" className="send-btn" aria-label={editing ? tr`Save` : tr`Send`} data-off={(!hasText && canRecord()) || undefined} disabled={!hasText} onMouseDown={(e) => e.preventDefault()} onClick={submit} {...sendTouch}><span key={String(!!editing)} className="swap"><Icon name={editing ? "check" : "send"} size={21} stroke={editing ? 2.6 : 2} /></span></button>
          </div>
        </div>
        {canRecord() && (
          <button type="button" className="round-btn mic-btn" data-off={hasText || undefined} inert={hasText} aria-label={recordMode === "voice" ? tr`Record voice message` : tr`Record video message`} title={tr`Click to record, right-click to switch between voice and video`}
            onTouchStart={holdMic} onClick={() => (setHeldRecording(false), setRecording(recordMode))} onContextMenu={(e) => (e.preventDefault(), !isTouch && setRecordMode((m) => (m === "voice" ? "round" : "voice")))}>
            <span key={recordMode} className="swap"><Icon name={recordMode === "voice" ? "mic" : "camera"} size={24} /></span>
          </button>
        )}
      </div>
      {panel && (
        <>
          {!isTouch && <div className="panel-scrim" onMouseDown={() => setPanel(false)} />}
          <ExpressionPanel room={room} onEmoji={insert}
            onCustomEmoji={(e) => { setCustomEmoji((s) => [...s, { shortcode: e.shortcode, mxc: e.mxc }]); insert(`:${e.shortcode}: `); }}
            onSticker={(s) => { setPanel(false); clearContext(); onSent(); attempt(() => sendSticker(target, s)); }}
            onGif={(g) => { setPanel(false); clearContext(); onSent(); attempt(() => getClient().sendEvent(room.roomId, threadId, EventType.RoomMessage, g as never)); }}
            onRemoveGif={(g) => confirmDialog({ title: tr`Remove this GIF?`, confirm: tr`Remove`, danger: true, onConfirm: async () => void (await toggleSavedGif(g)) })} />
        </>
      )}
      <input ref={photoPicker} type="file" accept="image/*,video/*" multiple hidden onChange={(e) => (addFiles([...(e.target.files ?? [])]), (e.target.value = ""))} />
      <input ref={filePicker} type="file" multiple hidden onChange={(e) => (addFiles([...(e.target.files ?? [])], true), (e.target.value = ""))} />
    </div>
  );
}

/** Turns stored HTML back into the markdown the user typed, near enough to edit. */
export function plainEditable(c: Record<string, any>, nameOf?: (userId: string) => string): string {
  if (typeof c.formatted_body !== "string") return plainBodyRaw(c);
  const tpl = document.createElement("template");
  tpl.innerHTML = c.formatted_body.replace(/<mx-reply>[\s\S]*?<\/mx-reply>/gi, "");
  const walk = (n: Node): string => {
    if (n.nodeType === Node.TEXT_NODE) return n.textContent ?? "";
    const inner = () => [...n.childNodes].map(walk).join("");
    if (!(n instanceof HTMLElement)) return inner();
    switch (n.tagName) {
      case "STRONG": case "B": return `**${inner()}**`;
      case "EM": case "I": return `*${inner()}*`;
      case "DEL": case "S": return `~~${inner()}~~`;
      case "CODE": return n.parentElement?.tagName === "PRE" ? inner() : `\`${inner()}\``;
      case "PRE": {
        const lang = /language-(\S+)/.exec(n.firstElementChild?.className ?? "")?.[1] ?? "";
        return `\`\`\`${lang}\n${inner().replace(/\n$/, "")}\n\`\`\`\n`;
      }
      case "BLOCKQUOTE": return inner().trim().split("\n").map((l) => `> ${l}`).join("\n") + "\n";
      case "BR": return "\n";
      case "P": return `${inner()}\n\n`;
      case "LI": return `${n.parentElement?.tagName === "OL" ? "1." : "-"} ${inner().trim()}\n`;
      case "IMG": return n.getAttribute("alt") ?? "";
      case "A": {
        const href = n.getAttribute("href") ?? "";
        const label = inner();
        const link = parseMatrixLink(href);
        if (link?.type === "user") return `@${nameOf?.(link.userId) ?? label.replace(/^@/, "")}`;
        return href === label ? href : `[${label}](${href})`;
      }
      case "SPAN": return n.hasAttribute("data-mx-spoiler") ? `||${inner()}||` : inner();
      default: return /^H[1-6]$/.test(n.tagName) ? `${"#".repeat(Number(n.tagName[1]))} ${inner()}\n` : inner();
    }
  };
  return walk(tpl.content).replace(/\n{3,}/g, "\n\n").trim();
}
const plainBodyRaw = (c: Record<string, any>) => (typeof c.body === "string" ? c.body : plainBody(c));

/** Who a message mentions, by its list or by its links. */
function peopleInText(c: Record<string, any>): string[] {
  const listed = c["m.mentions"]?.user_ids as unknown;
  const tpl = document.createElement("template");
  tpl.innerHTML = typeof c.formatted_body === "string" ? c.formatted_body : "";
  const linked = [...tpl.content.querySelectorAll("a")].map((a) => parseMatrixLink(a.getAttribute("href") ?? "")).flatMap((l) => (l?.type === "user" ? [l.userId] : []));
  return [...new Set([...(Array.isArray(listed) ? listed.filter((id): id is string => typeof id === "string") : []), ...linked])];
}
