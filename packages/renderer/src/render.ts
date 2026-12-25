import type {
  FillOp,
  GlazeOp,
  NoiseOp,
  Op,
  Painting,
  ScatterOp,
  StrokeOp,
  TextOp,
} from "@gaka/dsl";
import { createRng, deriveSeed, type Rng } from "./prng.ts";
import { fontOf, layoutText, type Measured, MIDDLE_TO_BASELINE, type TextLayout } from "./text.ts";

/**
 * The subset of CanvasRenderingContext2D the renderer relies on. Both the browser context and
 * @napi-rs/canvas satisfy it, which keeps one rendering code path for harness and distribution.
 */
export interface Ctx2D {
  globalAlpha: number;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  font: string;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): Measured;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  fill(): void;
  stroke(): void;
  clip(fillRule?: CanvasFillRule): void;
  save(): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  scale(x: number, y: number): void;
  globalCompositeOperation: GlobalCompositeOperation;
  drawImage(image: never, x: number, y: number): void;
  restore(): void;
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): {
    addColorStop(offset: number, color: string): void;
  };
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
  putImageData(data: { data: Uint8ClampedArray }, x: number, y: number): void;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Point {
  x: number;
  y: number;
}

/** Where an op paints: its bounding rectangle, plus the outline when the region is a polygon. */
interface Area {
  rect: Rect;
  /** Polygon vertices in pixels. Painting is clipped to it with the even-odd rule. */
  polygon?: Point[];
}

function resolveArea(p: Painting, regionName: string | undefined): Area {
  const { width, height } = p.canvas;
  const r = regionName === undefined ? undefined : p.regions?.[regionName];
  if (regionName !== undefined && r === undefined)
    throw new Error(`unknown region '${regionName}'`);
  if (r !== undefined && "points" in r) {
    const polygon = r.points.map((pt) => ({ x: pt.x * width, y: pt.y * height }));
    const xs = polygon.map((pt) => pt.x);
    const ys = polygon.map((pt) => pt.y);
    const x = Math.max(0, Math.floor(Math.min(...xs)));
    const y = Math.max(0, Math.floor(Math.min(...ys)));
    const right = Math.min(width, Math.ceil(Math.max(...xs)));
    const bottom = Math.min(height, Math.ceil(Math.max(...ys)));
    return {
      rect: {
        x: Math.min(x, width - 1),
        y: Math.min(y, height - 1),
        w: Math.max(1, right - x),
        h: Math.max(1, bottom - y),
      },
      polygon,
    };
  }
  const reg = r ?? { x: 0, y: 0, w: 1, h: 1 };
  const x = Math.round(reg.x * width);
  const y = Math.round(reg.y * height);
  return {
    rect: {
      x,
      y,
      w: Math.max(1, Math.min(width - x, Math.round(reg.w * width))),
      h: Math.max(1, Math.min(height - y, Math.round(reg.h * height))),
    },
  };
}

function clipTo(ctx: Ctx2D, polygon: Point[]): void {
  ctx.beginPath();
  polygon.forEach((pt, i) => {
    if (i === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  });
  ctx.closePath();
  ctx.clip("evenodd");
}

/**
 * Even-odd scanline test at pixel centres: for row `py`, returns the [start, end) pixel spans
 * inside the polygon. Used where canvas clipping does not apply (putImageData ignores the clip).
 */
export function insideSpans(polygon: readonly Point[], py: number): [number, number][] {
  const cy = py + 0.5;
  const xs: number[] = [];
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length] ?? a;
    // Half-open in y so a vertex shared by two edges is counted once.
    if (a.y <= cy !== b.y <= cy) xs.push(a.x + ((cy - a.y) / (b.y - a.y)) * (b.x - a.x));
  });
  xs.sort((m, n) => m - n);
  const spans: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    // Pixel px is inside when its centre px + 0.5 lies in [xs[i], xs[i + 1]).
    const start = Math.ceil((xs[i] ?? 0) - 0.5);
    const end = Math.ceil((xs[i + 1] ?? 0) - 0.5);
    if (end > start) spans.push([start, end]);
  }
  return spans;
}

function fill(ctx: Ctx2D, rect: Rect, op: FillOp): void {
  ctx.globalAlpha = op.opacity ?? 1;
  if (op.colorTo === undefined) {
    ctx.fillStyle = op.color;
  } else {
    const g = ctx.createLinearGradient(0, rect.y, 0, rect.y + rect.h);
    g.addColorStop(0, op.color);
    g.addColorStop(1, op.colorTo);
    ctx.fillStyle = g;
  }
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
}

/** Paints a fill or glaze that fades out towards the area's outline. */
function softFill(
  ctx: Ctx2D,
  area: Area,
  op: FillOp | GlazeOp,
  feather: number,
  canvas: Painting["canvas"],
): void {
  const { x, y, w, h } = area.rect;
  const sheet = newSheet(w, h);
  const whole = { x: 0, y: 0, w, h };
  if (op.op === "fill") fill(sheet.ctx, whole, { ...op, opacity: 1 });
  else glaze(sheet.ctx, whole, { ...op, opacity: 1 });
  const img = sheet.ctx.getImageData(0, 0, w, h);
  const keep = featherAt(area, feather, canvas);
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      const k = keep(x + col + 0.5, y + row + 0.5);
      // Smoothstep: a straight ramp shows a line where the fade begins.
      img.data[(row * w + col) * 4 + 3] = Math.round(255 * k * k * (3 - 2 * k));
    }
  }
  sheet.ctx.putImageData(img, 0, 0);
  ctx.globalAlpha = op.opacity ?? 1;
  ctx.drawImage(sheet.image as never, x, y);
}

function glaze(ctx: Ctx2D, rect: Rect, op: GlazeOp): void {
  ctx.globalAlpha = op.opacity;
  ctx.fillStyle = op.color;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
}

const LENGTH = { short: 0.02, medium: 0.06, long: 0.15 } as const;
const WIDTH = { fine: 0.003, medium: 0.008, broad: 0.02 } as const;
const DENSITY = { low: 0.4, medium: 1, high: 2.5 } as const;
const ANGLE = { horizontal: 0, vertical: Math.PI / 2, diagonal: -Math.PI / 4 } as const;

/**
 * For a feathered op: how much of the paint at a point is kept (for marks, how likely one centred
 * there is), from 0 on the outline (and outside it) to 1 at `feather` pixels inside. Sides along the canvas edge are not outlines: the
 * picture is cut there, so paint must reach them in full.
 */
export function featherAt(
  area: Area,
  feather: number,
  canvas: { width: number; height: number },
): (x: number, y: number) => number {
  const { x: left, y: top, w, h } = area.rect;
  const corners = area.polygon ?? [
    { x: left, y: top },
    { x: left + w, y: top },
    { x: left + w, y: top + h },
    { x: left, y: top + h },
  ];
  const all = corners.map((a, i) => [a, corners[(i + 1) % corners.length] ?? a] as const);
  const onEdge = (a: number, b: number, size: number) =>
    (a <= 0.5 && b <= 0.5) || (a >= size - 0.5 && b >= size - 0.5);
  const sides = all.filter(
    ([a, b]) => !onEdge(a.x, b.x, canvas.width) && !onEdge(a.y, b.y, canvas.height),
  );
  return (x, y) => {
    let inside = false;
    for (const [a, b] of all) {
      if (a.y <= y !== b.y <= y && x < a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x))
        inside = !inside;
    }
    if (!inside) return 0;
    let nearest = Number.POSITIVE_INFINITY;
    for (const [a, b] of sides) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length2 = dx * dx + dy * dy;
      const t =
        length2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / length2));
      nearest = Math.min(nearest, (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2);
    }
    return feather <= 0 ? 1 : Math.min(1, Math.sqrt(nearest) / feather);
  };
}

/** Places tried for one shape before it is left out (a sliver of a region in a large box). */
const SCATTER_TRIES = 200;

function scatter(
  ctx: Ctx2D,
  area: Area,
  op: ScatterOp,
  rng: Rng,
  canvas: Painting["canvas"],
): void {
  const { rect } = area;
  const unit = Math.min(canvas.width, canvas.height);
  const keep = featherAt(area, (op.feather ?? 0) * unit, canvas);
  ctx.globalAlpha = op.opacity ?? 1;
  for (let i = 0; i < op.count; i++) {
    const scale = op.size * unit * (1 + (rng() - 0.5) * 2 * (op.sizeJitter ?? 0.3));
    const turn = (op.angle ?? 0) + (rng() - 0.5) * 360 * (op.angleJitter ?? 1);
    const color = op.palette[Math.floor(rng() * op.palette.length)] ?? op.palette[0];
    // `count` is what is drawn: a place that is refused is drawn again somewhere else.
    for (let tries = 0; tries < SCATTER_TRIES; tries++) {
      const x = rect.x + rng() * rect.w;
      const y = rect.y + rng() * rect.h;
      if (rng() >= keep(x, y)) continue;
      const cos = Math.cos((turn * Math.PI) / 180) * scale;
      const sin = Math.sin((turn * Math.PI) / 180) * scale;
      ctx.fillStyle = color;
      ctx.beginPath();
      op.shape.forEach((pt, n) => {
        const px = x + (pt.x - 0.5) * cos - (pt.y - 0.5) * sin;
        const py = y + (pt.x - 0.5) * sin + (pt.y - 0.5) * cos;
        if (n === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fill();
      break;
    }
  }
}

function strokes(ctx: Ctx2D, area: Area, op: StrokeOp, rng: Rng, canvas: Painting["canvas"]): void {
  const { rect } = area;
  const unit = Math.min(canvas.width, canvas.height);
  const keep = op.feather ? featherAt(area, op.feather * unit, canvas) : undefined;
  const len = LENGTH[op.length ?? "medium"] * unit;
  const lineWidth = Math.max(1, WIDTH[op.width ?? "medium"] * unit);
  // Stroke count scales with area so density means the same thing at any resolution.
  const count = Math.round(
    ((rect.w * rect.h) / (len * lineWidth)) * 0.6 * DENSITY[op.density ?? "medium"],
  );
  const jitter = op.jitter ?? 0.1;
  ctx.globalAlpha = op.opacity ?? 0.6;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  for (let i = 0; i < count; i++) {
    const dir = op.dir ?? "horizontal";
    const base = dir === "random" ? rng() * Math.PI : ANGLE[dir];
    const angle = base + (rng() - 0.5) * jitter * Math.PI;
    const cx = rect.x + rng() * rect.w;
    const cy = rect.y + rng() * rect.h;
    const l = len * (0.6 + rng() * 0.8);
    const dx = (Math.cos(angle) * l) / 2;
    const dy = (Math.sin(angle) * l) / 2;
    ctx.strokeStyle = op.palette[Math.floor(rng() * op.palette.length)] ?? op.palette[0];
    // Drawn only with a feather, so hard-edged strokes keep the random numbers they always had.
    if (keep !== undefined && rng() >= keep(cx, cy)) continue;
    ctx.beginPath();
    ctx.moveTo(cx - dx, cy - dy);
    ctx.lineTo(cx + dx, cy + dy);
    ctx.stroke();
  }
}

function noise(ctx: Ctx2D, area: Area, op: NoiseOp, rng: Rng): void {
  const { rect, polygon } = area;
  const img = ctx.getImageData(rect.x, rect.y, rect.w, rect.h);
  const d = img.data;
  const amp = op.strength * 255;
  // putImageData ignores the clip, so a polygon is masked here. The RNG is drawn for every pixel
  // of the bounding box either way, so the grain inside does not depend on the outline's shape.
  const inside = polygon === undefined ? undefined : new Uint8Array(rect.w * rect.h);
  if (polygon !== undefined && inside !== undefined) {
    for (let row = 0; row < rect.h; row++) {
      for (const [s, e] of insideSpans(polygon, rect.y + row)) {
        const from = Math.max(0, s - rect.x);
        const to = Math.min(rect.w, e - rect.x);
        if (to > from) inside.fill(1, row * rect.w + from, row * rect.w + to);
      }
    }
  }
  for (let i = 0; i < d.length; i += 4) {
    const n = (rng() - 0.5) * 2 * amp;
    if (inside !== undefined && inside[i / 4] === 0) continue;
    d[i] = (d[i] ?? 0) + n;
    d[i + 1] = (d[i + 1] ?? 0) + n;
    d[i + 2] = (d[i + 2] ?? 0) + n;
  }
  ctx.putImageData(img, rect.x, rect.y);
}

/** Works out the lines of a text op. Leaves the context's font set for drawing them. */
export function placeText(ctx: Ctx2D, p: Painting, op: TextOp): TextLayout {
  const size = op.size * Math.min(p.canvas.width, p.canvas.height);
  ctx.font = fontOf(op, size);
  return layoutText(op, resolveArea(p, op.region).rect, size, (s) => ctx.measureText(s));
}

/** A blank canvas of the same kind as the one being painted. */
interface Sheet {
  image: unknown;
  ctx: Ctx2D;
}
let newSheet = (width: number, height: number): Sheet => {
  const image = new OffscreenCanvas(width, height);
  return { image, ctx: image.getContext("2d") as unknown as Ctx2D };
};

/** Replaces how blank canvases are made. Browsers need nothing; Node has no OffscreenCanvas. */
export function useSheets(make: typeof newSheet): void {
  newSheet = make;
}

function drawLetters(ctx: Ctx2D, layout: TextLayout, color: string): void {
  ctx.fillStyle = color;
  for (const g of layout.lines.flatMap((l) => l.glyphs)) {
    ctx.save();
    ctx.translate(g.x, g.y);
    if (g.rotate !== 0) ctx.rotate(g.rotate);
    if (g.scale !== 1) ctx.scale(g.scale, g.scale);
    ctx.fillText(g.text, -g.width / 2, layout.size * MIDDLE_TO_BASELINE);
    ctx.restore();
  }
}

/** Draws a text op. The fonts must be registered (Node) or loaded (browser) first. */
export function drawText(ctx: Ctx2D, p: Painting, op: TextOp, rng: Rng): void {
  const layout = placeText(ctx, p, op);
  ctx.globalAlpha = op.opacity ?? 1;
  if (op.paint === undefined || op.paint.length === 0) {
    drawLetters(ctx, layout, op.color);
    return;
  }
  // The letters go on a blank sheet, where "source-atop" keeps paint inside them.
  const { width, height } = p.canvas;
  const sheet = newSheet(width, height);
  sheet.ctx.font = fontOf(op, layout.size);
  drawLetters(sheet.ctx, layout, op.color);
  sheet.ctx.globalCompositeOperation = "source-atop";
  // One pixel more on each side, because the canvas rounds the ink it measures.
  const x = Math.min(width - 1, Math.max(0, Math.floor(layout.box.x) - 1));
  const y = Math.min(height - 1, Math.max(0, Math.floor(layout.box.y) - 1));
  const rect = {
    x,
    y,
    w: Math.max(1, Math.min(width, Math.ceil(layout.box.x + layout.box.w) + 1) - x),
    h: Math.max(1, Math.min(height, Math.ceil(layout.box.y + layout.box.h) + 1) - y),
  };
  for (const inner of op.paint) {
    paintArea(
      sheet.ctx,
      p,
      inner,
      inner.region === undefined ? { rect } : resolveArea(p, inner.region),
      rng,
    );
  }
  ctx.drawImage(sheet.image as never, 0, 0);
}

/** Paints one op that is not text over an area. */
function paintArea(ctx: Ctx2D, p: Painting, op: Exclude<Op, TextOp>, area: Area, rng: Rng): void {
  const { rect } = area;
  ctx.save();
  // Noise masks itself. Marks with a soft edge and scattered shapes may cross the outline.
  const clipped = op.op !== "noise" && op.op !== "scatter" && !op.feather;
  const unit = Math.min(p.canvas.width, p.canvas.height);
  if (area.polygon !== undefined && clipped) clipTo(ctx, area.polygon);
  switch (op.op) {
    case "fill":
      if (op.feather) softFill(ctx, area, op, op.feather * unit, p.canvas);
      else fill(ctx, rect, op);
      break;
    case "glaze":
      if (op.feather) softFill(ctx, area, op, op.feather * unit, p.canvas);
      else glaze(ctx, rect, op);
      break;
    case "stroke":
      strokes(ctx, area, op, rng, p.canvas);
      break;
    case "noise":
      noise(ctx, area, op, rng);
      break;
    case "scatter":
      scatter(ctx, area, op, rng, p.canvas);
      break;
  }
  ctx.restore();
}

function applyOp(ctx: Ctx2D, p: Painting, op: Op, rng: Rng): void {
  if (op.op !== "text") {
    paintArea(ctx, p, op, resolveArea(p, op.region), rng);
    return;
  }
  ctx.save();
  drawText(ctx, p, op, rng);
  ctx.restore();
}

/**
 * Renders a validated painting. Each op gets its own RNG stream derived from
 * (seed, layer id, op index), so editing one layer never changes the strokes of another.
 */
export function render(ctx: Ctx2D, p: Painting): void {
  renderPartial(ctx, p, () => true);
}

/** One op of a painting, named by its layer id and its index in that layer. */
export interface BrushStep {
  layer: string;
  op: number;
}

/**
 * Renders only the ops for which `shown` is true, in painting order. Because each op keeps the
 * RNG stream of its (layer id, op index), a partial render draws exactly what the full render
 * draws for those ops: showing ops one by one ends on the same picture as render().
 */
export function renderPartial(
  ctx: Ctx2D,
  p: Painting,
  shown: (layer: string, op: number) => boolean,
): void {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, p.canvas.width, p.canvas.height);
  ctx.restore();
  for (const layer of p.layers) {
    layer.ops.forEach((op, i) => {
      if (shown(layer.id, i))
        applyOp(ctx, p, op, createRng(deriveSeed(p.canvas.seed, layer.id, i)));
    });
  }
}

/** The ops of the given layers in painting order: the steps a brush replay draws one at a time. */
export function brushSteps(p: Painting, layers: readonly string[]): BrushStep[] {
  const wanted = new Set(layers);
  return p.layers
    .filter((l) => wanted.has(l.id))
    .flatMap((l) => l.ops.map((_, op) => ({ layer: l.id, op })));
}

/**
 * Renders frame `count` of a brush replay: every op of the layers not being replayed, plus the
 * first `count` replay steps. Frame 0 shows the replayed layers empty; frame steps.length is the
 * finished painting.
 */
export function renderReplayFrame(
  ctx: Ctx2D,
  p: Painting,
  steps: readonly BrushStep[],
  count: number,
): void {
  const replayed = new Set(steps.map((s) => s.layer));
  const done = new Set(steps.slice(0, count).map((s) => `${s.layer}\u0000${s.op}`));
  renderPartial(ctx, p, (layer, op) => !replayed.has(layer) || done.has(`${layer}\u0000${op}`));
}
