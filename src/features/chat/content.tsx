/** What goes inside a bubble: text, media, files, voice, polls, places. */
import { tr } from "@/i18n";
import { useSound } from "@/audioSession";
import { SpokenText, TranscriptButton, TranscriptText } from "./transcript";
import { decode as decodeBlurhash } from "blurhash";
import {
  M_POLL_RESPONSE,
  M_POLL_START,
  PollEvent,
  type MatrixEvent,
  type Poll,
  type Room,
} from "matrix-js-sdk";
import { memo, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { MAP_STYLE_DARK, MAP_STYLE_LIGHT } from "@/config";
import { useClient } from "@/matrix/client";
import { captionOf, currentContent, fileNameOf, isRoundVideo, isVoice, memberName, peopleIn, spokenWords, stripReplyFallback } from "@/matrix/events";
import { piecesOf, wholeOf } from "@/matrix/gallery";
import { firstUrl, jumboEmojiCount, renderBody } from "@/matrix/format";
import { linkFacts, mayPreview } from "@/matrix/linkPreview";
import { downloadBlob, sourceOf, thumbOf, useMedia, type MediaSource } from "@/matrix/media";
import { endPoll, votePoll } from "@/matrix/messages";
import { copyText, haptic, isTouch, openExternal, saveFile } from "@/platform";
import { useSettings } from "@/settings";
import { useAsync, useInView } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { ProgressRing, Spinner } from "@/ui/kit";
import { attempt, useUi } from "@/ui/store";
import { duration, fileSize, plural } from "@/ui/time";
import { openLink } from "./navigate";
import { cycleRate, playAudio, seekAudio, usePlayer } from "./player";
import { albumAround } from "./timelineModel";

/* ---------- text ---------- */

const COPY_ICON = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

export const RichText = memo(function RichText({ html, className = "" }: { html: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let live = true;
    for (const img of el.querySelectorAll<HTMLImageElement>("img[data-mxc]")) {
      void downloadBlob({ mxc: img.dataset.mxc! }, { thumb: { w: 96, h: 96 } })
        .then((b) => {
          if (!live) return;
          const url = URL.createObjectURL(b);
          img.onload = () => URL.revokeObjectURL(url);
          img.src = url;
        })
        .catch(() => img.replaceWith(img.alt));
    }
    for (const pre of el.querySelectorAll("pre")) {
      if (pre.querySelector(".code-copy")) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "code-copy";
      button.setAttribute("aria-label", tr`Copy code`);
      button.innerHTML = COPY_ICON;
      pre.prepend(button);
    }
    // Only what says it's in some language. Guessing coloured words in plain text.
    const blocks = el.querySelectorAll<HTMLElement>("pre code[class*='language-']");
    if (blocks.length) {
      void import("highlight.js/lib/common").then(({ default: hljs }) => {
        if (live) blocks.forEach((b) => b.textContent!.length < 20_000 && hljs.highlightElement(b));
      });
    }
    return () => {
      live = false;
    };
  }, [html]);
  const onClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    const hidden = target.closest<HTMLElement>(".spoiler:not([data-open])");
    if (hidden) {
      e.preventDefault();
      e.stopPropagation();
      hidden.dataset.open = "";
      return;
    }
    const code = target.closest(".code-copy")?.parentElement;
    if (code) {
      e.preventDefault();
      e.stopPropagation();
      haptic("light");
      void attempt(() => copyText((code.textContent ?? "").replace(/\n$/, "")), tr`Code copied`);
      return;
    }
    const a = target.closest("a");
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    if (a.href) openLink(a.getAttribute("href")!, a.textContent ?? "");
  };
  return <div ref={ref} className={`rich ${className}`} dir="auto" onClick={onClick} onKeyDown={(e) => e.key === "Enter" && onClick(e as never)} dangerouslySetInnerHTML={{ __html: html }} />;
});

export function TextBody({ ev, room }: { ev: MatrixEvent; room: Room }) {
  const c = currentContent(ev);
  const edited = ev.replacingEventId();
  const html = useMemo(() => renderBody(c, stripReplyFallback, peopleIn(room, c)), [ev, edited, c.body]);
  const emote = c.msgtype === "m.emote";
  return <RichText html={emote ? `<em>${renderBody({ body: memberName(room, ev.getSender()) }, (s) => s)}</em> ${html}` : html} />;
}
export function jumboCount(ev: MatrixEvent): number {
  const c = ev.getContent();
  if (ev.getType() !== "m.room.message" || c.msgtype !== "m.text" || c.formatted_body) return 0;
  return useSettings.getState().bigEmoji ? jumboEmojiCount(stripReplyFallback(String(c.body ?? ""))) : 0;
}

/* ---------- photos and videos ---------- */

function Blur({ hash }: { hash?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!hash || !ref.current) return;
    try {
      const ctx = ref.current.getContext("2d")!;
      const img = ctx.createImageData(32, 32);
      img.data.set(decodeBlurhash(hash, 32, 32));
      ctx.putImageData(img, 0, 0);
    } catch {
      // Malformed hashes just mean no preview.
    }
  }, [hash]);
  return <canvas ref={ref} className="blur" width={32} height={32} aria-hidden />;
}

interface MediaInfo {
  w?: number;
  h?: number;
  mimetype?: string;
  size?: number;
  duration?: number;
  "xyz.amorgan.blurhash"?: string;
}
export function mediaBox(info: MediaInfo | undefined, maxW = 420, maxH = 420): { width: number; height: number } {
  const w = Number(info?.w) || 320;
  const h = Number(info?.h) || 240;
  const k = Math.min(maxW / w, maxH / h, 1.6);
  return { width: Math.max(120, Math.round(w * k)), height: Math.max(90, Math.round(h * k)) };
}

const SPOILER_KEY = "page.codeberg.everypizza.msc4193.spoiler";

export function MediaTile({ ev, onOpen, fill }: { ev: MatrixEvent; onOpen: () => void; fill?: boolean }) {
  const c = currentContent(ev);
  const info = (c.info ?? {}) as MediaInfo;
  const video = c.msgtype === "m.video";
  const gif = info.mimetype === "image/gif";
  const s = useSettings();
  const ref = useRef<HTMLButtonElement>(null);
  const near = useInView(ref);
  const [requested, setRequested] = useState(false);
  const [revealed, setRevealed] = useState(!c[SPOILER_KEY]);
  const thumb = thumbOf(c.info);
  const full = sourceOf(c);
  // Small unencrypted images need no separate thumbnail; the server scales them.
  const preview: MediaSource | null = thumb ?? (video ? null : full);
  const wantPhoto = near && (s.autoDownloadPhotos || requested);
  const still = useMedia(gif && s.autoplayGifs ? null : preview, {
    enabled: wantPhoto,
    thumb: preview?.mxc && !thumb && !gif ? { w: 800, h: 600 } : undefined,
    mimetype: thumb ? "image/jpeg" : info.mimetype,
  });
  const anim = useMedia(gif && s.autoplayGifs ? full : null, { enabled: wantPhoto, mimetype: info.mimetype });
  const shown = anim.url ?? still.url;
  const error = still.error ?? anim.error;
  const label = video ? tr`Play video` : gif ? tr`Open GIF` : tr`Open photo`;
  return (
    <button ref={ref} type="button" className="media-tile" aria-label={revealed ? label : tr`Hidden media. Show`} data-fill={fill || undefined}
      onClick={(e) => {
        e.stopPropagation();
        if (!revealed) setRevealed(true);
        else if (!shown && !video && !requested && !s.autoDownloadPhotos) setRequested(true);
        else onOpen();
      }}>
      <Blur hash={info["xyz.amorgan.blurhash"]} />
      {shown && <img src={shown} alt={captionOf(c) ?? ""} draggable={false} data-hidden={!revealed || undefined} />}
      {!revealed && <span className="media-overlay"><Icon name="eye-off" size={26} /></span>}
      {revealed && !shown && !error && preview && (wantPhoto ? <span className="media-overlay"><ProgressRing value={Math.max(still.progress, anim.progress)} /></span> : <span className="media-overlay"><Icon name="download" size={26} /></span>)}
      {error && <span className="media-overlay" title={error}><Icon name="alert" size={26} /></span>}
      {revealed && video && <span className="media-overlay play"><Icon name="play" size={26} /></span>}
      {(video || gif) && <span className="media-badge">{gif ? tr`GIF` : duration(info.duration)}</span>}
    </button>
  );
}

/** An album is laid out in rows of up to three, like Telegram's photo mosaics. */
export function albumRows<T>(all: T[]): T[][] {
  const n = all.length;
  // Rows of two come first, and no photo is left alone at the end.
  const pairs = n === 1 || n === 3 ? 0 : n % 3 === 1 ? 2 : n % 3 === 2 ? 1 : 0;
  const pattern = n === 1 ? [1] : n === 3 ? [1, 2] : [...Array<number>(pairs).fill(2), ...Array<number>((n - pairs * 2) / 3).fill(3)];
  let i = 0;
  return pattern.map((size) => all.slice(i, (i += size)));
}
export const albumRowHeight = (count: number) => (count === 1 ? 240 : count === 2 ? 170 : 120);
export function Album({ events, onOpen }: { events: MatrixEvent[]; onOpen: (ev: MatrixEvent) => void }) {
  const rows = albumRows(events);
  return (
    <div className="album">
      {rows.map((row, r) => (
        <div key={r} className="album-row" style={{ height: albumRowHeight(row.length) }}>
          {row.map((ev) => <MediaTile key={ev.getId()} ev={ev} fill onOpen={() => onOpen(ev)} />)}
        </div>
      ))}
    </div>
  );
}

export function RoundVideo({ ev }: { ev: MatrixEvent }) {
  const c = currentContent(ev);
  const info = (c.info ?? {}) as MediaInfo;
  const ref = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const near = useInView(ref, "200px");
  const media = useMedia(sourceOf(c), { enabled: near, mimetype: info.mimetype });
  const still = useMedia(thumbOf(c.info), { enabled: near, mimetype: "image/jpeg" });
  const [sound, setSound] = useState(false);
  /** An iPhone that saves power doesn't start videos by itself. */
  const [playing, setPlaying] = useState(false);
  useSound(sound);
  const [progress, setProgress] = useState(0);
  const start = () => void video.current?.play().catch(() => undefined);
  const toggle = () => {
    const v = video.current;
    if (!v) return;
    if (!sound) {
      v.currentTime = 0;
      setSound(true);
      start();
    } else if (v.paused) start();
    else v.pause();
  };
  return (
    <div className="round-wrap">
    <div ref={ref} className="round-video" role="button" tabIndex={0} aria-label={tr`Video message`} onClick={(e) => (e.stopPropagation(), toggle())} onKeyDown={(e) => e.key === "Enter" && toggle()}>
      <Blur hash={info["xyz.amorgan.blurhash"]} />
      {still.url && <img src={still.url} alt="" draggable={false} />}
      {media.url ? (
        <video ref={video} src={media.url} autoPlay loop={!sound} muted={!sound} playsInline onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={(e) => {
          // It goes on without sound, as before.
          e.currentTarget.muted = true;
          setSound(false);
          start();
        }} onTimeUpdate={(e) => setProgress(e.currentTarget.currentTime / (e.currentTarget.duration || 1))} />
      ) : <span className="media-overlay" title={media.error ?? undefined}>{media.error ? <Icon name="alert" size={26} /> : <ProgressRing value={media.progress} />}</span>}
      {media.url && !playing && <span className="media-overlay"><Icon name="play" size={26} /></span>}
      {sound && <svg viewBox="0 0 100 100" className="round-progress" aria-hidden><circle cx="50" cy="50" r="48.5" pathLength={1} strokeDasharray={`${progress} 1`} /></svg>}
      {!sound && playing && <span className="round-muted"><Icon name="mic-off" size={14} /></span>}
    </div>
    <TranscriptButton ev={ev} />
    <TranscriptText ev={ev} />
    </div>
  );
}

export function StickerBody({ ev }: { ev: MatrixEvent }) {
  const c = ev.getContent();
  const media = useMedia(sourceOf(c), { mimetype: (c.info as MediaInfo | undefined)?.mimetype });
  const box = mediaBox(c.info as MediaInfo, 200, 200);
  return <div className="sticker" style={box}>{media.url ? <img src={media.url} alt={String(c.body ?? tr`Sticker`)} draggable={false} /> : <Spinner size={20} />}</div>;
}

/* ---------- voice and audio ---------- */

const FLAT = Array.from({ length: 48 }, () => 0.12);
export function resample(values: number[], n: number): number[] {
  if (!values.length) return FLAT;
  return Array.from({ length: n }, (_, i) => {
    const from = Math.floor((i * values.length) / n);
    const to = Math.max(from + 1, Math.floor(((i + 1) * values.length) / n));
    return Math.max(...values.slice(from, to));
  });
}

export function AudioBody({ ev }: { ev: MatrixEvent }) {
  const c = ev.getContent();
  const voice = isVoice(c);
  const words = useMemo(() => spokenWords(c), [c]);
  const active = usePlayer((s) => s.event?.getId() === ev.getId());
  const playing = usePlayer((s) => active && s.playing);
  const loading = usePlayer((s) => active && s.loading);
  const position = usePlayer((s) => (active ? s.position : 0));
  const rate = usePlayer((s) => s.rate);
  const total = ((c.info as MediaInfo | undefined)?.duration ?? (c["org.matrix.msc1767.audio"] as { duration?: number } | undefined)?.duration ?? 0) / 1000;
  const bars = useMemo(() => {
    const wave = (c["org.matrix.msc1767.audio"] as { waveform?: unknown } | undefined)?.waveform;
    return resample(Array.isArray(wave) ? wave.map((v) => (Number(v) || 0) / 1024) : [], 48);
  }, [ev]);
  const done = total ? position / total : 0;
  return (
    <>
    <div className="audio" onClick={(e) => e.stopPropagation()}>
      <button type="button" className="audio-play" aria-label={playing ? tr`Pause` : tr`Play`} onClick={() => void playAudio(ev)}>
        {loading ? <Spinner size={22} /> : <Icon name={playing ? "pause" : "play"} size={22} />}
      </button>
      <div className="audio-main">
        {voice ? (
          <div className="waveform" role="slider" aria-label={tr`Position`} aria-valuenow={Math.round(done * 100)} tabIndex={active ? 0 : -1}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              if (active) seekAudio((e.clientX - r.left) / r.width);
              else void playAudio(ev);
            }}
            onKeyDown={(e) => active && (e.key === "ArrowRight" ? seekAudio(done + 0.05) : e.key === "ArrowLeft" && seekAudio(done - 0.05))}>
            {bars.map((v, i) => <i key={i} data-on={i / bars.length < done || undefined} style={{ height: `${Math.max(10, Math.min(1, v) * 100)}%` }} />)}
          </div>
        ) : (
          <>
            <span className="file-name">{fileNameOf(c)}</span>
            {active && <input type="range" min={0} max={1000} value={done * 1000} aria-label={tr`Position`} onChange={(e) => seekAudio(Number(e.target.value) / 1000)} />}
          </>
        )}
        <span className="audio-time">{duration((active ? position : total) * 1000)}{!voice && ` · ${fileSize((c.info as MediaInfo | undefined)?.size)}`}</span>
      </div>
      {active && voice && <button type="button" className="rate" onClick={cycleRate} aria-label={tr`Speed ${rate}x`}>{rate}×</button>}
      {voice && !words && <TranscriptButton ev={ev} />}
    </div>
    {words ? <SpokenText ev={ev} words={words} /> : voice && <TranscriptText ev={ev} />}
    </>
  );
}

/* ---------- files ---------- */

export function FileBody({ ev }: { ev: MatrixEvent }) {
  const c = ev.getContent();
  const info = (c.info ?? {}) as MediaInfo;
  const name = fileNameOf(c);
  const [progress, setProgress] = useState<number | null>(null);
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? "file";
  const open = () =>
    attempt(async () => {
      if (progress !== null) return;
      const source = sourceOf(c);
      if (!source) throw new Error(tr`This file has no address`);
      setProgress(0);
      try {
        const blob = await downloadBlob(source, { mimetype: info.mimetype, onProgress: (l, t) => setProgress(t ? l / t : 0.5) });
        await saveFile(blob, name);
      } finally {
        setProgress(null);
      }
    });
  return (
    <button type="button" className="file" onClick={(e) => (e.stopPropagation(), open())}>
      <span className="file-icon" data-ext={ext.toLowerCase()}>{progress !== null ? <ProgressRing value={progress} size={42} /> : <><Icon name="download" size={20} /><b>{ext}</b></>}</span>
      <span className="file-main"><span className="file-name">{name}</span><span className="file-size">{progress !== null ? tr`${Math.round(progress * 100)}% of ${fileSize(info.size)}` : fileSize(info.size)}</span></span>
    </button>
  );
}

/* ---------- link preview ---------- */

export function LinkPreview({ ev, room }: { ev: MatrixEvent; room: Room }) {
  const client = useClient();
  const s = useSettings();
  const url = firstUrl(ev.getContent());
  const allowed = mayPreview(room, s);
  const ref = useRef<HTMLDivElement>(null);
  const near = useInView(ref);
  const { data } = useAsync(async () => {
    if (!url || !allowed || !near) return null;
    return linkFacts(client, url, ev.getTs());
  }, [url, allowed, near]);
  const image = typeof data?.["og:image"] === "string" && data["og:image"].startsWith("mxc://") ? data["og:image"] : null;
  const large = image && Number(data?.["og:image:width"]) > 300;
  const media = useMedia(image ? { mxc: image } : null, { thumb: { w: 640, h: 480 } });
  if (!url || !allowed) return null;
  if (!data || (!data["og:title"] && !data["og:description"])) return <div ref={ref} />;
  return (
    <button type="button" className="link-preview" data-large={large || undefined} onClick={(e) => (e.stopPropagation(), void openExternal(url))}>
      <span className="lp-site">{data["og:site_name"] ?? new URL(url).hostname}</span>
      {data["og:title"] && <span className="lp-title">{String(data["og:title"])}</span>}
      {data["og:description"] && <span className="lp-desc">{String(data["og:description"])}</span>}
      {media.url && <img src={media.url} alt="" />}
    </button>
  );
}

/* ---------- polls ---------- */

type RawAnswer = { id: string } & Record<string, unknown>;
const textOf = (o: Record<string, unknown> | undefined) => String(o?.["m.text"] ?? o?.["org.matrix.msc1767.text"] ?? o?.body ?? "");

export function PollBody({ ev, room }: { ev: MatrixEvent; room: Room }) {
  const client = useClient();
  const me = client.getSafeUserId();
  const [, render] = useReducer((n: number) => n + 1, 0);
  const [responses, setResponses] = useState<MatrixEvent[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const c = ev.getContent();
  const start = (c[M_POLL_START.name] ?? c[M_POLL_START.altName]) as { question?: Record<string, unknown>; answers?: RawAnswer[]; max_selections?: number; kind?: string };
  const answers = (Array.isArray(start?.answers) ? start.answers : []).filter((a) => typeof a?.id === "string").slice(0, 20);
  const max = Math.max(1, Number(start?.max_selections) || 1);
  const poll: Poll | undefined = room.polls.get(ev.getId() ?? "");
  useEffect(() => {
    if (!poll) return;
    // Null for a poll that the SDK can't make sense of.
    const update = (r: { getRelations(): MatrixEvent[] } | null) => setResponses([...(r?.getRelations() ?? [])]);
    poll.on(PollEvent.Responses, update);
    poll.on(PollEvent.End, render);
    void poll.getResponses().then(update);
    return () => {
      poll.off(PollEvent.Responses, update);
      poll.off(PollEvent.End, render);
    };
  }, [poll]);

  // Each person's latest valid response counts.
  const votes = new Map<string, { ts: number; ids: string[] }>();
  for (const r of responses) {
    const rc = r.getContent();
    const ids = ((rc[M_POLL_RESPONSE.name] ?? rc[M_POLL_RESPONSE.altName]) as { answers?: unknown } | undefined)?.answers;
    const prev = votes.get(r.getSender()!);
    if (!prev || r.getTs() >= prev.ts) votes.set(r.getSender()!, { ts: r.getTs(), ids: (Array.isArray(ids) ? (ids as string[]) : []).filter((id) => answers.some((a) => a.id === id)).slice(0, max) });
  }
  const mine = votes.get(me)?.ids ?? [];
  const ended = !!poll?.isEnded;
  const hidden = String(start?.kind).includes("undisclosed") && !ended;
  const showResults = ended || (mine.length > 0 && !hidden);
  const voters = [...votes.values()].filter((v) => v.ids.length).length;
  const count = (id: string) => [...votes.values()].filter((v) => v.ids.includes(id)).length;
  const best = Math.max(0, ...answers.map((a) => count(a.id)));
  const vote = (ids: string[]) => attempt(async () => (await votePoll(ev, ids), setChosen([])));
  const canEnd = ev.getSender() === me && !ended;
  return (
    <div className="poll" onClick={(e) => e.stopPropagation()}>
      <b>{textOf(start?.question)}</b>
      <span className="poll-kind">{ended ? tr`Final results` : `${hidden ? tr`Anonymous poll` : tr`Poll`}${max > 1 ? tr` · multiple answers` : ""}`}</span>
      {answers.map((a) => {
        const n = count(a.id);
        const pct = voters ? Math.round((n / voters) * 100) : 0;
        const on = mine.includes(a.id) || chosen.includes(a.id);
        return (
          <button key={a.id} type="button" className="poll-answer" data-on={on || undefined} data-best={(showResults && n > 0 && n === best) || undefined} disabled={ended} aria-pressed={on}
            onClick={() => (max === 1 ? vote(mine.includes(a.id) ? [] : [a.id]) : setChosen((s) => (s.includes(a.id) ? s.filter((x) => x !== a.id) : s.length < max ? [...s, a.id] : s)))}>
            <span className="poll-mark">{showResults ? `${pct}%` : on ? <Icon name="check" size={14} stroke={3} /> : null}</span>
            <span className="poll-text">{textOf(a)}<i data-off={!showResults || undefined} style={{ width: `${pct}%` }} /></span>
          </button>
        );
      })}
      <span className="poll-foot">
        {chosen.length > 0 ? <button type="button" className="link" onClick={() => vote(chosen)}>{tr`Vote`}</button>
          : mine.length > 0 && !ended && max > 1 ? <button type="button" className="link" onClick={() => vote([])}>{tr`Retract vote`}</button>
          : voters ? plural(voters, "vote") : tr`No votes yet`}
        {canEnd && <button type="button" className="link" onClick={() => attempt(() => endPoll(ev))}>{tr`End poll`}</button>}
      </span>
    </div>
  );
}

/* ---------- location ---------- */

export function parseGeo(uri: unknown): { lat: number; lon: number } | null {
  const m = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(String(uri ?? ""));
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

export function MapView({ lat, lon, zoom = 14, interactive, onMove }: { lat: number; lon: number; zoom?: number; interactive?: boolean; onMove?: (lat: number, lon: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const map = useRef<import("maplibre-gl").Map | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([import("maplibre-gl"), import("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"), import("maplibre-gl/dist/maplibre-gl.css")]).then(([gl, worker]) => {
      if (!live || !ref.current) return;
      gl.setWorkerUrl(worker.default);
      const dark = document.documentElement.dataset.theme !== "light";
      const m = new gl.Map({ container: ref.current, style: dark ? MAP_STYLE_DARK : MAP_STYLE_LIGHT, center: [lon, lat], zoom, interactive: !!interactive, attributionControl: { compact: true } });
      m.on("error", () => !m.isStyleLoaded() && setFailed(true));
      if (onMove) m.on("move", () => onMove(m.getCenter().lat, m.getCenter().lng));
      // The credit starts unfolded and would cover half of a small map. It stays one tap away behind the (i).
      m.once("load", () => ref.current?.querySelector(".maplibregl-compact-show")?.classList.remove("maplibregl-compact-show"));
      map.current = m;
    }, () => setFailed(true));
    return () => {
      live = false;
      map.current?.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    if (!interactive) map.current?.setCenter([lon, lat]);
  }, [lat, lon]);
  return <div className="map"><div ref={ref} className="map-canvas" />{failed && <span className="map-failed">{tr`Map unavailable`}</span>}<span className="map-pin"><Icon name="pinmap" size={34} /></span></div>;
}

/** With maps turned off in Settings, nothing is asked of the map server until someone wants to see this one. */
export function AskedMap({ ready = true, ...map }: Parameters<typeof MapView>[0] & { ready?: boolean }) {
  const loadMaps = useSettings((s) => s.loadMaps);
  const [show, setShow] = useState(loadMaps);
  if (!show) return <button type="button" className="map-off" onClick={() => setShow(true)}><Icon name="pinmap" size={30} />{tr`Show map`}</button>;
  return ready ? <MapView {...map} /> : <div className="map" />;
}

export function LocationBody({ ev }: { ev: MatrixEvent }) {
  const c = ev.getContent();
  const ref = useRef<HTMLDivElement>(null);
  const near = useInView(ref, "100px");
  // Maps are heavy to start, so not while the chat is still sliding in.
  const [calm, setCalm] = useState(!isTouch);
  useEffect(() => {
    const t = setTimeout(() => setCalm(true), 450);
    return () => clearTimeout(t);
  }, []);
  const uri = c.geo_uri ?? c["m.location"]?.uri ?? c["org.matrix.msc3488.location"]?.uri;
  const geo = parseGeo(uri);
  if (!geo) return <span className="muted">{tr`Location unavailable`}</span>;
  const open = () => void openExternal(`https://www.openstreetmap.org/?mlat=${geo.lat}&mlon=${geo.lon}#map=16/${geo.lat}/${geo.lon}`);
  return (
    <div ref={ref} className="location" onClick={(e) => e.stopPropagation()}>
      <AskedMap {...geo} ready={near && calm} />
      <button type="button" className="location-foot" onClick={open}><b>{c["org.matrix.msc3488.asset"]?.type === "m.pin" ? tr`Pinned place` : tr`Location`}</b><span>{geo.lat.toFixed(5)}, {geo.lon.toFixed(5)}</span></button>
    </div>
  );
}

/* ---------- dispatcher helpers ---------- */

/** Opens a photo with the others around it: those of the chat, or those of the thread with the album it's about. */
export function openViewer(room: Room, ev: MatrixEvent, threadId: string | null): void {
  const id = wholeOf(ev).getId()!;
  let events = room.getUnfilteredTimelineSet().getTimelineForEvent(id)?.getEvents() ?? [];
  if (threadId) {
    const set = room.getThread(threadId)?.timelineSet;
    const about = albumAround(room, threadId);
    const root = room.findEventById(threadId);
    const replies = (set?.getTimelineForEvent(id) ?? set?.getLiveTimeline())?.getEvents() ?? [];
    events = [...(about.length ? about : root ? [root] : []), ...replies.filter((e) => e.getId() !== threadId)];
  }
  const media = events.flatMap(piecesOf).filter((e) => !e.isRedacted() && ["m.image", "m.video"].includes(String(e.getContent().msgtype)) && !isRoundVideo(e.getContent()));
  useUi.setState({ viewer: { roomId: room.roomId, eventId: ev.getId()!, events: media.some((e) => e.getId() === ev.getId()) ? media : [ev] } });
}
export const isInlineMedia = (ev: MatrixEvent) => {
  const c = ev.getContent();
  return ev.getType() === "m.room.message" && (c.msgtype === "m.image" || c.msgtype === "m.video") && !isRoundVideo(c);
};

export const LocationBodyFrom = ({ label }: { label: string }) => <div className="map-off"><Icon name="pinmap" size={30} />{label}</div>;
