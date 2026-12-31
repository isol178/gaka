// A painting on a page: it can be enlarged, and painted once more before the person's eyes
// (docs/plans/web-ui-refresh.md, P6).
import type { Painting } from "@gaka/dsl";
import { BrushReplay, type Ctx2D } from "@gaka/renderer";
import type { TargetedEvent } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { FRAME_MS, loadFonts } from "../painting-in-page.ts";
import type { Point as Stop } from "./model.ts";
import { Button, Failed, Loading } from "./ui.tsx";
import { fitted, moved, type Point, type Size, type View, WHOLE, zoomed } from "./zoom.ts";

export function Picture(props: {
  src: string;
  alt: string;
  size?: Size | null;
  /** A small one that is there sooner, shown until the whole one has come. */
  preview?: string;
  /** Gets the painting to replay. Without it there is only the picture. */
  painting?: () => Promise<Painting>;
  /** Where the eye goes, to lay over it. */
  marks?: Stop[] | undefined;
}) {
  const { src, alt, size, preview, painting, marks } = props;
  const [replaying, setReplaying] = useState(false);
  const [large, setLarge] = useState(false);
  const again = useRef<HTMLDivElement>(null);
  const close = () => {
    setReplaying(false);
    // Back to the button the replay was started with, once it is there again.
    setTimeout(() => again.current?.querySelector("button")?.focus());
  };
  if (replaying && painting !== undefined)
    return <Player painting={painting} name={alt} onClose={close} />;
  return (
    <div class="picture-box">
      <button
        type="button"
        class="enlarge"
        aria-label={`${alt}を拡大する`}
        onClick={() => setLarge(true)}
      >
        <img
          src={src}
          alt={alt}
          {...(size ?? {})}
          {...(preview !== undefined ? { style: { backgroundImage: `url("${preview}")` } } : {})}
          onLoad={(e) => {
            // The small one would show through where the painting is transparent.
            e.currentTarget.style.backgroundImage = "";
          }}
        />
        <Marks at={marks} />
      </button>
      <div class="buttons" ref={again}>
        {painting !== undefined && (
          <Button onClick={() => setReplaying(true)}>描く様子を再生</Button>
        )}
        <Button onClick={() => setLarge(true)}>拡大する</Button>
      </div>
      {large && <Enlarged src={src} alt={alt} onClose={() => setLarge(false)} />}
    </div>
  );
}

/** Numbers over a picture, in the order the eye goes. What they stand for is beside it, in words. */
export function Marks({ at }: { at: Stop[] | undefined }) {
  return (
    <span class="marks" aria-hidden="true">
      {(at ?? []).map((p, i) => (
        <span
          // The same place can come twice, so its number is part of the name.
          key={`${i}-${p.what}`}
          style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
        >
          {i + 1}
        </span>
      ))}
    </span>
  );
}

// ---- The replay ----

const SPEEDS = [0.5, 1, 2, 4];

/** Paints the picture op by op. It starts by itself, because the person has just asked for it. */
function Player(props: { painting: () => Promise<Painting>; name: string; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const brush = useRef<BrushReplay | undefined>(undefined);
  const main = useRef<HTMLDivElement>(null);
  const [painting, setPainting] = useState<Painting | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [at, setAt] = useState({ painted: 0, of: 0 });
  /** Where the person is dragging the position to. */
  const [dragged, setDragged] = useState<number | undefined>(undefined);

  useEffect(() => {
    let stop = false;
    props
      .painting()
      .then(async (p) => {
        await loadFonts(p);
        if (!stop) setPainting(p);
      })
      .catch((err: unknown) => {
        if (!stop) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      stop = true;
    };
  }, []);

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d", { willReadFrequently: true });
    if (painting === undefined || !ctx) return;
    const layers = painting.layers.map((l) => l.id);
    brush.current = new BrushReplay(ctx as unknown as Ctx2D, painting, layers);
    setAt(brush.current.progress);
    main.current?.querySelector("button")?.focus();
  }, [painting]);

  useEffect(() => {
    if (!playing || painting === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const b = brush.current;
      if (b === undefined) return;
      const from = performance.now();
      for (let n = 0; n < Math.max(1, speed); n++) b.next();
      setAt(b.progress);
      if (b.done) return setPlaying(false);
      const wait = FRAME_MS / Math.min(1, speed) - (performance.now() - from);
      timer = setTimeout(tick, Math.max(0, wait));
    };
    timer = setTimeout(tick, FRAME_MS);
    return () => clearTimeout(timer);
  }, [playing, painting, speed]);

  const seek = (count: number) => {
    brush.current?.seek(count);
    if (brush.current !== undefined) setAt(brush.current.progress);
  };
  const over = at.of > 0 && at.painted === at.of && !playing;
  const toggle = () => {
    if (over) seek(0);
    setPlaying(over || !playing);
  };

  if (error !== undefined)
    return (
      <div class="picture-box">
        <Failed>再生できません（{error}）</Failed>
        <div class="buttons">
          <Button onClick={props.onClose}>絵に戻る</Button>
        </div>
      </div>
    );
  if (painting === undefined) return <Loading />;
  const { width, height } = painting.canvas;
  return (
    <div class="picture-box">
      <canvas
        ref={canvas}
        width={width}
        height={height}
        role="img"
        aria-label={`${props.name}を描く様子`}
      />
      <div class="player">
        <div class="buttons" ref={main}>
          <Button onClick={toggle}>{over ? "もう一度再生" : playing ? "止める" : "再生"}</Button>
          <Button onClick={props.onClose}>絵に戻る</Button>
        </div>
        <label class="speed">
          速さ
          <select value={speed} onChange={(e) => setSpeed(Number(e.currentTarget.value))}>
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {s} 倍
              </option>
            ))}
          </select>
        </label>
        <input
          type="range"
          min={0}
          max={at.of}
          value={dragged ?? at.painted}
          aria-label="再生の位置"
          aria-valuetext={`${at.of} 筆のうち ${at.painted} 筆目`}
          // Going back paints everything up to there again, so not at every step of a drag.
          onInput={(e) => {
            setPlaying(false);
            setDragged(Number(e.currentTarget.value));
          }}
          onChange={(e) => {
            seek(Number(e.currentTarget.value));
            setDragged(undefined);
          }}
        />
        <span class="meta">
          {dragged ?? at.painted}/{at.of} 筆
        </span>
      </div>
    </div>
  );
}

// ---- The enlarged picture ----

/** How much one press of a button or a key enlarges, and a double click. */
const STEP = 1.5;
const LEAP = 3;
/** How far an arrow key moves the picture. */
const PACE = 80;

/** The picture alone in the window, to look at closely: with buttons, keys, a wheel or two fingers. */
export function Enlarged(props: { src: string; alt: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const fingers = useRef(new Map<number, Point>());
  const [size, setSize] = useState<Size | undefined>(undefined);
  const [view, setView] = useState<View>(WHOLE);
  const [box, setBox] = useState<Size>({ width: 1, height: 1 });

  useEffect(() => {
    dialog.current?.showModal();
    const measure = () => {
      const s = stage.current;
      if (s !== null) setBox({ width: s.clientWidth, height: s.clientHeight });
      setView(WHOLE);
    };
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, []);

  const zoom = (factor: number, at: Point = { x: 0, y: 0 }) => {
    if (size !== undefined) setView((v) => zoomed(v, factor, at, size, box));
  };
  const move = (by: Point) => {
    if (size !== undefined) setView((v) => moved(v, by, size, box));
  };
  /** A point of the window, measured from the middle of the stage. */
  const place = (e: { clientX: number; clientY: number }): Point => {
    const r = stage.current?.getBoundingClientRect();
    if (r === undefined) return { x: 0, y: 0 };
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  };

  const down = (e: TargetedEvent<HTMLDivElement, PointerEvent>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, place(e));
  };
  const drag = (e: TargetedEvent<HTMLDivElement, PointerEvent>) => {
    const was = fingers.current.get(e.pointerId);
    if (was === undefined) return;
    const now = place(e);
    const other = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1];
    fingers.current.set(e.pointerId, now);
    if (other === undefined) return move({ x: now.x - was.x, y: now.y - was.y });
    // Two fingers: the picture follows the middle between them, and grows as they part.
    const apart = (p: Point) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
    move({ x: (now.x - was.x) / 2, y: (now.y - was.y) / 2 });
    zoom(apart(now) / apart(was), { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 });
  };
  const up = (e: TargetedEvent<HTMLDivElement, PointerEvent>) => {
    fingers.current.delete(e.pointerId);
  };
  const keys: Record<string, () => void> = {
    "+": () => zoom(STEP),
    ";": () => zoom(STEP),
    "=": () => zoom(STEP),
    "-": () => zoom(1 / STEP),
    "0": () => setView(WHOLE),
    ArrowLeft: () => move({ x: PACE, y: 0 }),
    ArrowRight: () => move({ x: -PACE, y: 0 }),
    ArrowUp: () => move({ x: 0, y: PACE }),
    ArrowDown: () => move({ x: 0, y: -PACE }),
  };
  const fit = size === undefined ? undefined : fitted(size, box);
  return (
    <dialog
      class="enlarged"
      ref={dialog}
      aria-label={`${props.alt}の拡大`}
      onClose={props.onClose}
      onKeyDown={(e) => {
        const act = e.ctrlKey || e.metaKey ? undefined : keys[e.key];
        if (act === undefined) return;
        e.preventDefault();
        act();
      }}
    >
      <div class="buttons">
        <Button onClick={() => dialog.current?.close()}>閉じる</Button>
        <Button onClick={() => zoom(1 / STEP)} disabled={view.scale === 1}>
          縮小
        </Button>
        {/* How far it can go depends on the picture, so not before that is there. */}
        <Button onClick={() => zoom(STEP)} disabled={size === undefined}>
          拡大
        </Button>
        <Button onClick={() => setView(WHOLE)} disabled={view.scale === 1}>
          全体を表示
        </Button>
        <span class="meta" aria-live="polite">
          {Math.round(view.scale * 100)}%
        </span>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the buttons and keys above do the same. */}
      <div
        class="stage"
        ref={stage}
        onPointerDown={down}
        onPointerMove={drag}
        onPointerUp={up}
        onPointerCancel={up}
        onDblClick={(e) => (view.scale > 1 ? setView(WHOLE) : zoom(LEAP, place(e)))}
        onWheel={(e) => {
          e.preventDefault();
          // Two fingers on a trackpad come as a wheel with Ctrl, in much smaller steps.
          zoom(Math.exp(-e.deltaY / (e.ctrlKey ? 100 : 400)), place(e));
        }}
      >
        <img
          src={props.src}
          alt={props.alt}
          draggable={false}
          onLoad={(e) => {
            const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
            setSize({ width, height });
          }}
          style={{
            ...(fit !== undefined ? { width: `${fit.width}px`, height: `${fit.height}px` } : {}),
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
        />
      </div>
    </dialog>
  );
}
