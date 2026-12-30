/** Voice and round video messages. */
import { tr } from "@/i18n";
import { takeSound } from "@/audioSession";
import { useCall } from "@/matrix/calls";
import { useGroupCall } from "@/matrix/groupCall";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { Attachment } from "@/matrix/messages";
import { holdRestart } from "@/matrix/recover";
import { haptic } from "@/platform";
import { Icon } from "@/ui/Icon";
import { duration } from "@/ui/time";
import { useSettings } from "@/settings";
import { tapMicrophone, transcribe, wordsToText, type Word } from "@/speech";
import { Spinner } from "@/ui/kit";
import { toast } from "@/ui/store";
import { resample } from "./content";
import { LiveCard, useLiveText } from "./LiveText";

const AUDIO_TYPES = ["audio/ogg;codecs=opus", "audio/mp4", "audio/webm;codecs=opus"];
const VIDEO_TYPES = ["video/mp4", "video/webm;codecs=vp9,opus", "video/webm"];
const pickType = (types: string[]) => types.find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
const extOf = (mime: string) => (mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "mp4" : "webm");
export const canRecord = () => typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
const MAX_ROUND_MS = 60_000;
/** Anything shorter was a slip of the finger, as in Telegram. */
const MIN_MS = 500;
/** The same distances and delay as people know from Telegram. */
export const HOLD = { start: 190, cancel: 150, letGoCancel: 100, lock: 110 };

export interface RecorderHandle {
  /** The finger that started the recording moved: how far left and up, in pixels. */
  slide(left: number, up: number): void;
  /** The finger can go. The recording continues with buttons. */
  lock(): void;
  finish(how: "send" | "cancel"): void;
}

interface Props {
  mode: "voice" | "round";
  held?: boolean;
  title: string;
  /** Records a voice for a text that's already written, so nothing is written out. */
  forText?: boolean;
  ref?: Ref<RecorderHandle>;
  onDone: (a: Attachment) => void;
  /** Send only the words. */
  onText: (text: string) => void;
  /** Look the words over first. With the recording, unless only the words are wanted. */
  onEdit: (text: string, a: Attachment | null) => void;
  onCancel: () => void;
  onError: (message: string) => void;
}

export function RecorderBar({ mode, held: startHeld = false, title, forText = false, ref, onDone, onText, onEdit, onCancel, onError }: Props) {
  const sends = useSettings((s) => s.voiceSend);
  const [sending, setSending] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [paused, setPaused] = useState(false);
  const [ready, setReady] = useState(false);
  const [held, setHeld] = useState(startHeld);
  const bar = useRef<HTMLDivElement>(null);
  const spoken = useLiveText(title, mode === "voice" && !forText && (!held || sends !== "voice"));
  const words = useRef<Word[]>([]);
  const pushSpeech = useRef(spoken.push);
  pushSpeech.current = spoken.push;
  const preview = useRef<HTMLVideoElement>(null);
  const meter = useRef<HTMLDivElement>(null);
  const rec = useRef<{ recorder: MediaRecorder; type: string; chunks: Blob[]; stream: MediaStream; levels: number[]; ctx?: AudioContext; started: number; before: number; timer: ReturnType<typeof setInterval> } | null>(null);
  const time = useRef(0);
  /** The finished recording. */
  const file = useRef<Blob | null>(null);
  const levels = useRef<number[]>([]);
  const over = useRef(false);

  useEffect(() => holdRestart(() => true), []);
  useEffect(() => {
    let live = true;
    const giveBack = takeSound();
    void (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
          video: mode === "round" ? { facingMode: "user", width: { ideal: 480 }, height: { ideal: 480 }, aspectRatio: 1 } : false,
        });
        if (!live) return stream.getTracks().forEach((t) => t.stop());
        const mimeType = pickType(mode === "voice" ? AUDIO_TYPES : VIDEO_TYPES);
        const recorder = new MediaRecorder(stream, { mimeType: mimeType || undefined, audioBitsPerSecond: 32_000, videoBitsPerSecond: 1_000_000 });
        const type = (recorder.mimeType || mimeType).split(";")[0] || (mode === "voice" ? "audio/webm" : "video/webm");
        const r: NonNullable<typeof rec.current> = { recorder, type, chunks: [], stream, levels: levels.current, started: Date.now(), before: 0, timer: 0 as unknown as ReturnType<typeof setInterval> };
        recorder.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
        // Before anything else: every moment until here is speech that gets lost.
        recorder.start(250);
        r.started = Date.now();
        rec.current = r;
        let loudness = () => 0;
        r.timer = setInterval(() => {
          if (recorder.state !== "recording") return;
          const level = loudness();
          r.levels.push(level);
          bar.current?.style.setProperty("--level", String(level));
          time.current = r.before + Date.now() - r.started;
          setElapsed(time.current);
          if (mode === "round" && time.current >= MAX_ROUND_MS) void finish("send");
        }, 60);
        if (preview.current) {
          preview.current.srcObject = stream;
          void preview.current.play();
        }
        haptic("light");
        setReady(true);
        try {
          loudness = listenTo(r);
        } catch (e) {
          console.warn("No sound level", e); // The recording itself doesn't need it.
        }
      } catch (e) {
        if (!live) return;
        onError((e as Error).name === "NotAllowedError" ? mode === "voice" ? tr`Allow microphone access to record` : tr`Allow camera access to record` : tr`Couldn't start recording`);
        onCancel();
      }
    })();
    return () => {
      live = false;
      over.current = true;
      cleanup();
      giveBack();
    };
  }, []);

  /** Passes the sound on to be written out, and returns how to ask how loud it is. */
  const listenTo = (r: NonNullable<typeof rec.current>) => {
    const ctx = (r.ctx = new AudioContext());
    // iOS holds the sound back after calls, other apps or a change of headphones, and doesn't start again by itself.
    const keepRunning = () => void (ctx.state !== "running" && ctx.state !== "closed" && ctx.resume().catch(() => undefined));
    ctx.onstatechange = keepRunning;
    keepRunning();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    const microphone = ctx.createMediaStreamSource(r.stream);
    microphone.connect(analyser);
    if (mode === "voice" && spoken.on && !forText) void tapMicrophone(ctx, microphone, (pcm) => r.recorder.state === "recording" && pushSpeech.current(pcm)).catch((e) => console.warn("No live text", e));
    const buf = new Float32Array(analyser.fftSize);
    return () => {
      analyser.getFloatTimeDomainData(buf);
      return Math.min(1, Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length) * 4.5);
    };
  };
  const cleanup = () => {
    const r = rec.current;
    if (!r) return;
    rec.current = null;
    clearInterval(r.timer);
    if (r.recorder.state !== "inactive") r.recorder.stop();
    r.stream.getTracks().forEach((t) => t.stop());
    void r.ctx?.close().catch(() => undefined);
  };
  /** Ends the recording and keeps it as a file. */
  const stop = async (): Promise<Blob> => {
    const r = rec.current;
    if (r) {
      if (r.recorder.state !== "inactive") await new Promise<void>((done) => ((r.recorder.onstop = () => done()), r.recorder.stop()));
      file.current = new Blob(r.chunks, { type: r.type });
      cleanup();
    }
    return file.current ?? new Blob();
  };
  const finish = async (how: "send" | "edit" | "cancel") => {
    if (over.current) return;
    over.current = true;
    if (how === "cancel") return cleanup(), onCancel();
    const blob = await stop();
    if (time.current < MIN_MS || !blob.size) {
      toast(mode === "voice" ? tr`Hold longer to record a voice message` : tr`Hold longer to record a video message`);
      return onCancel();
    }
    const { type } = blob;
    const name = `${mode === "voice" ? "Voice message" : "Video message"}.${extOf(type)}`;
    const a: Attachment = { id: crypto.randomUUID(), file: new File([blob], name, { type }), as: mode, durationMs: time.current, waveform: resample(levels.current, 100), previewUrl: mode === "round" ? URL.createObjectURL(blob) : undefined, words: words.current.length ? words.current : undefined };
    if (how === "edit") onEdit(wordsToText(words.current), a);
    else onDone(a);
  };
  useImperativeHandle(ref, () => ({
    slide: (left, up) => {
      bar.current?.style.setProperty("--left", `${left}px`);
      bar.current?.style.setProperty("--up", String(Math.min(1, up / HOLD.lock)));
    },
    lock: () => setHeld(false),
    finish: (how) => void (how === "send" ? send() : finish(how)),
  }));
  const busy = useRef(false);
  const within = (ms: number, w: Promise<Word[]>) => Promise.race([w.catch(() => []), new Promise<Word[]>((r) => setTimeout(() => r([]), ms))]);
  /** Stops listening and waits for the last words. Not for long: the voice matters more. */
  const lastWords = async () => {
    if (rec.current?.recorder.state === "recording") togglePause();
    setSending(true);
    words.current = await within(6000, spoken.finish());
    // The sound never got through while recording. The recording itself has it all.
    if (!words.current.length && spoken.missed(time.current)) words.current = await within(20_000, stop().then((b) => transcribe(b, title, () => undefined)).then((t) => t.words));
    return wordsToText(words.current);
  };
  const send = async () => {
    if (busy.current) return;
    if (mode === "voice" && !forText && spoken.on && !spoken.ready && sends === "text" && rec.current && time.current >= MIN_MS) {
      if (rec.current.recorder.state === "recording") togglePause();
      setHeld(false);
      return toast(tr`Kite can't turn speech into text yet. Download a language, or choose Voice to send the recording.`);
    }
    if (mode !== "voice" || forText || !spoken.on || !spoken.ready || sends === "voice" || !rec.current || time.current < MIN_MS) return finish("send");
    busy.current = true;
    const text = await lastWords();
    if (sends === "both") return finish("send");
    if (text) return void finish("cancel"), onText(text);
    noWords();
  };
  const editWords = async () => {
    if (busy.current) return;
    busy.current = true;
    const text = await lastWords();
    if (text && sends !== "text") return finish("edit");
    if (text) return void finish("cancel"), onEdit(text, null);
    noWords();
  };
  const noWords = () => {
    toast(tr`No words recognised. Choose Voice to send the recording.`);
    // It's over already, so it waits next to the text field.
    if (file.current) return void finish("edit");
    busy.current = false;
    setSending(false);
    setHeld(false);
  };
  const togglePause = () => {
    const r = rec.current;
    if (!r) return;
    if (r.recorder.state === "recording") {
      r.recorder.pause();
      r.before += Date.now() - r.started;
      setPaused(true);
    } else {
      r.recorder.resume();
      r.started = Date.now();
      setPaused(false);
    }
  };
  // A call takes over the microphone. The recording waits until the user resumes it.
  const [called, inGroup] = [useCall((s) => !!s.call), useGroupCall((s) => !!s.roomId)];
  const inCall = called || inGroup;
  useEffect(() => {
    if (inCall && rec.current?.recorder.state === "recording") togglePause();
  }, [inCall]);
  return (
    <>
      {mode === "round" && <div className="round-preview"><video ref={preview} muted playsInline /><svg viewBox="0 0 100 100" aria-hidden><circle cx="50" cy="50" r="48.5" pathLength={1} strokeDasharray={`${elapsed / MAX_ROUND_MS} 1`} /></svg></div>}
      {mode === "voice" && !forText && ready && (!held || (sends !== "voice" && spoken.ready)) && <LiveCard live={spoken} held={held} busy={sending} onEdit={() => void editWords()} />}
      <div className="recorder" ref={bar} onMouseDown={(e) => e.preventDefault()} data-held={held || undefined} role="group" aria-label={mode === "voice" ? tr`Recording voice message` : tr`Recording video message`}>
        {held && <span className="rec-slide"><Icon name="back" size={16} />{tr`Slide to cancel`}</span>}
        {held && <span className="rec-lock" aria-hidden><Icon name="lock" size={18} /><Icon name="up" size={16} /></span>}
        <button type="button" className="icon-btn danger" aria-label={tr`Discard recording`} onClick={() => void finish("cancel")}><Icon name="trash" /></button>
        <span className="rec-dot" data-paused={paused || undefined} />
        <span className="rec-time">{duration(elapsed)}</span>
        <div className="rec-meter" ref={meter} aria-hidden>{Array.from({ length: 28 }, (_, i) => <i key={i} style={{ "--i": Math.abs(Math.sin(i * 1.7)) } as React.CSSProperties} />)}</div>
        <button type="button" className="icon-btn" aria-label={paused ? tr`Resume` : tr`Pause`} onClick={togglePause}><Icon name={paused ? "mic" : "pause"} /></button>
        <button type="button" className="send-btn" aria-label={forText ? tr`Add recording` : tr`Send recording`} disabled={!ready || sending} onClick={() => void send()}>{sending ? <Spinner size={20} /> : <Icon name={held ? (mode === "voice" ? "mic" : "camera") : forText ? "check" : "send"} />}</button>
      </div>
    </>
  );
}
