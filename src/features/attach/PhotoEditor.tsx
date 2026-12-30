import { tr } from "@/i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { haptic } from "@/platform";
import { useEvent, useModalFocus } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { Button, IconButton, Spinner } from "@/ui/kit";
import { errorText, toast } from "@/ui/store";
import { dragFrame, framed, gripAt, turnRect, turnStroke, WHOLE, type Grip, type Rect, type Stroke } from "./crop";

const MAX_SIDE = 2560;
const COLORS = ["#ffffff", "#111111", "#ff3b30", "#ff9500", "#ffd60a", "#34c759", "#0a84ff", "#bf5af2"];
const WIDTHS = [0.004, 0.009, 0.02];
const SHAPES = [[tr`Square`, 1], ["4:3", 4 / 3], ["3:4", 3 / 4], ["16:9", 16 / 9]] as const;

export const editable = (type: string) => /^image\/(png|jpe?g|webp|avif|heic|heif)$/.test(type);

/** Cut, turn and draw on a photo before it's sent. The original stays as it is, `onDone` gets a new file. */
export function PhotoEditor({ load, onDone, onClose }: { load: () => Promise<File>; onDone: (file: File, size: { w: number; h: number }) => void; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [file, setFile] = useState<File | null>(null);
  /** The picture, turned as it is now. */
  const [base, setBase] = useState<HTMLCanvasElement | null>(null);
  const [mode, setMode] = useState<"crop" | "draw">("crop");
  const [frame, setFrame] = useState<Rect>(WHOLE);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [color, setColor] = useState(COLORS[2]!);
  const [width, setWidth] = useState(WIDTHS[1]!);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const [busy, setBusy] = useState(false);
  const changed = strokes.length > 0 || frame !== WHOLE || !!base?.dataset.turned;
  useModalFocus(root, onClose);

  useEffect(() => {
    let gone = false;
    load().then(async (f) => {
      const bmp = await createImageBitmap(f, { imageOrientation: "from-image" });
      const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
      const c = Object.assign(document.createElement("canvas"), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
      c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close();
      if (gone) return;
      setFile(f);
      setBase(c);
    }).catch((e: unknown) => {
      if (gone) return;
      toast(errorText(e));
      onClose();
    });
    return () => void (gone = true);
  }, []);
  useLayoutEffect(() => {
    const el = stage.current!;
    const measure = () => setRoom({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // Cutting needs the whole picture. Drawing shows what will be left of it.
  const shown = mode === "crop" ? WHOLE : frame;
  const size = base ? { w: base.width * shown.w, h: base.height * shown.h } : { w: 1, h: 1 };
  const k = Math.min((room.w - 32) / size.w, (room.h - 32) / size.h);
  const box = { w: Math.max(0, size.w * k), h: Math.max(0, size.h * k) };

  useLayoutEffect(() => {
    const c = canvas.current;
    if (!c || !base || !box.w) return;
    const dpr = Math.min(devicePixelRatio, 3);
    c.width = Math.round(box.w * dpr);
    c.height = Math.round(box.h * dpr);
    paint(c, base, shown, strokes);
  }, [base, strokes, shown, box.w, box.h]);

  /* One finger or the mouse, for the frame or the pen. */
  const held = useRef<{ x: number; y: number; from: Rect; grip: Grip } | null>(null);
  const place = (e: React.PointerEvent) => {
    const b = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  const inPicture = (p: { x: number; y: number }): [number, number] => [shown.x + (p.x / box.w) * shown.w, shown.y + (p.y / box.h) * shown.h];
  const down = (e: React.PointerEvent) => {
    if (!base || !e.isPrimary) return;
    const p = place(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (mode === "draw") return setStrokes((s) => [...s, { color, width: width * Math.max(shown.w, shown.h), points: [inPicture(p)] }]);
    const grip = gripAt(p.x, p.y, { x: frame.x * box.w, y: frame.y * box.h, w: frame.w * box.w, h: frame.h * box.h });
    if (grip) held.current = { ...p, from: frame, grip };
  };
  const move = (e: React.PointerEvent) => {
    if (!e.isPrimary || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const p = place(e);
    if (mode === "draw") {
      const at = inPicture(p);
      return setStrokes((s) => [...s.slice(0, -1), { ...s.at(-1)!, points: [...s.at(-1)!.points, at] }]);
    }
    const h = held.current;
    if (h) setFrame(dragFrame(h.from, h.grip, (p.x - h.x) / box.w, (p.y - h.y) / box.h, { w: Math.min(1, 48 / box.w), h: Math.min(1, 48 / box.h) }));
  };
  const up = () => void (held.current = null);

  const turn = () => {
    if (!base) return;
    haptic("light");
    const c = Object.assign(document.createElement("canvas"), { width: base.height, height: base.width });
    const ctx = c.getContext("2d")!;
    ctx.translate(c.width, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(base, 0, 0);
    c.dataset.turned = "true";
    setBase(c);
    setFrame((f) => (f === WHOLE ? f : turnRect(f)));
    setStrokes((s) => s.map(turnStroke));
  };
  const done = useEvent(async () => {
    if (!base || !file || busy) return;
    if (!changed) return onClose();
    setBusy(true);
    try {
      const c = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(base.width * frame.w)), height: Math.max(1, Math.round(base.height * frame.h)) });
      paint(c, base, frame, strokes);
      // Screenshots stay sharp, and see-through parts stay so.
      const type = file.type === "image/png" ? "image/png" : "image/jpeg";
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, type, 0.93));
      if (!blob) throw new Error(tr`Couldn't save the photo`);
      onDone(new File([blob], file.name.replace(/\.\w+$/, "") + (type === "image/png" ? ".png" : ".jpg"), { type }), { w: c.width, h: c.height });
    } catch (e) {
      toast(errorText(e));
      setBusy(false);
    }
  });

  return (
    <div ref={root} className="editor" role="dialog" aria-modal="true" aria-label={tr`Edit photo`} tabIndex={-1} data-own-drag onMouseDown={(e) => e.stopPropagation()}>
      <header>
        <Button variant="plain" onClick={onClose}>{tr`Cancel`}</Button>
        <div className="editor-modes" role="tablist">
          <button type="button" role="tab" aria-selected={mode === "crop"} onClick={() => setMode("crop")}><Icon name="crop" size={19} />{tr`Crop`}</button>
          <button type="button" role="tab" aria-selected={mode === "draw"} onClick={() => setMode("draw")}><Icon name="edit" size={18} />{tr`Draw`}</button>
        </div>
        <Button variant="plain" busy={busy} disabled={!base} onClick={() => void done()}>{tr`Done`}</Button>
      </header>
      <div ref={stage} className="editor-stage" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {!base && <Spinner />}
        <div className="editor-picture" style={{ width: box.w, height: box.h }} data-mode={mode}>
          <canvas ref={canvas} />
          {base && mode === "crop" && (
            <div className="editor-frame" style={{ left: `${frame.x * 100}%`, top: `${frame.y * 100}%`, width: `${frame.w * 100}%`, height: `${frame.h * 100}%` }}><i /><i /><i /><i /></div>
          )}
        </div>
      </div>
      <footer>
        {mode === "crop" ? (
          <>
            <IconButton icon="rotate" label={tr`Turn right`} onClick={turn} />
            <div className="editor-choices">{base && SHAPES.map(([label, ratio]) => <button key={label} type="button" onClick={() => setFrame(framed(ratio, { w: base.width, h: base.height }))}>{label}</button>)}</div>
            <button type="button" className="editor-reset" disabled={frame === WHOLE} onClick={() => setFrame(WHOLE)}>{tr`Reset`}</button>
          </>
        ) : (
          <>
            <IconButton icon="undo" label={tr`Undo`} disabled={!strokes.length} onClick={() => setStrokes((s) => s.slice(0, -1))} />
            <div className="editor-choices">{COLORS.map((c) => <button key={c} type="button" className="editor-color" aria-label={tr`Colour ${c}`} aria-pressed={c === color} style={{ background: c }} onClick={() => setColor(c)} />)}</div>
            <div className="editor-widths">{WIDTHS.map((w, i) => <button key={w} type="button" aria-label={[tr`Thin`, tr`Medium`, tr`Thick`][i]} aria-pressed={w === width} onClick={() => setWidth(w)}><i style={{ width: 5 + i * 6, height: 5 + i * 6 }} /></button>)}</div>
          </>
        )}
      </footer>
    </div>
  );
}

/** Draws this part of the picture with its strokes, filling the canvas. */
function paint(to: HTMLCanvasElement, base: HTMLCanvasElement, part: Rect, strokes: Stroke[]): void {
  const ctx = to.getContext("2d")!;
  ctx.clearRect(0, 0, to.width, to.height);
  ctx.drawImage(base, part.x * base.width, part.y * base.height, part.w * base.width, part.h * base.height, 0, 0, to.width, to.height);
  const [kx, ky] = [to.width / part.w, to.height / part.h];
  ctx.lineCap = ctx.lineJoin = "round";
  for (const s of strokes) {
    const at = s.points.map(([x, y]) => [(x - part.x) * kx, (y - part.y) * ky] as const);
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width * Math.max(kx, ky);
    ctx.beginPath();
    ctx.moveTo(...at[0]!);
    // Through the middles between the points, so a quick finger still draws a curve.
    for (let i = 1; i < at.length - 1; i++) ctx.quadraticCurveTo(...at[i]!, (at[i]![0] + at[i + 1]![0]) / 2, (at[i]![1] + at[i + 1]![1]) / 2);
    ctx.lineTo(...at.at(-1)!);
    ctx.stroke();
  }
}
