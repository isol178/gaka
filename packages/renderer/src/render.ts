import type {
  EllipseRegion,
  FillOp,
  GlazeOp,
  Gradient,
  NoiseOp,
  Op,
  Painting,
  PolygonRegion,
  ScatterOp,
  ScriptOp,
  StrokeOp,
  TextOp,
} from "@gaka/dsl";
import { createRng, deriveSeed, type Rng } from "./prng.ts";
import { fontOf, layoutText, type Measured, MIDDLE_TO_BASELINE, type TextLayout } from "./text.ts";

interface CanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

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
  lineJoin: CanvasLineJoin;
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
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradientLike;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): CanvasGradientLike;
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

/** Where an op paints: its bounding rectangle, plus the outline when the region is a polygon or ellipse. */
interface Area {
  rect: Rect;
  /** Vertices in pixels; a curved outline is made of many short sides. Painting is clipped to it with the even-odd rule. */
  polygon?: Point[];
}

/** Length in pixels of the straight pieces a curved side is drawn with, and the most of them. */
const PIECE = 4;
const MAX_PIECES = 64;

/** True for a side that runs along the canvas edge: the picture is cut there. */
function onCanvasEdge(a: Point, b: Point, canvas: Painting["canvas"]): boolean {
  const along = (m: number, n: number, size: number) =>
    (m <= 0.5 && n <= 0.5) || (m >= size - 0.5 && n >= size - 0.5);
  return along(a.x, b.x, canvas.width) || along(a.y, b.y, canvas.height);
}

/**
 * Bends the sides of a polygon into a curve through its points (Catmull-Rom), given as a polygon of
 * short sides so that everything that paints a polygon works as before. A side's handles are never
 * longer than a third of it: without that limit a short side next to a long one loops. Sides along
 * the canvas edge stay straight, and so do the corners at their ends.
 */
export function smoothed(
  polygon: readonly Point[],
  smooth: number,
  canvas: Painting["canvas"],
): Point[] {
  const at = (i: number) => polygon[(i + polygon.length) % polygon.length] as Point;
  const fixed = polygon.map(
    (pt, i) => onCanvasEdge(at(i - 1), pt, canvas) || onCanvasEdge(pt, at(i + 1), canvas),
  );
  /** The handle of point `i` for a side of length `side`, pointing along the outline. */
  const handle = (i: number, side: number): Point => {
    const dx = at(i + 1).x - at(i - 1).x;
    const dy = at(i + 1).y - at(i - 1).y;
    const chord = Math.sqrt(dx * dx + dy * dy);
    if (chord === 0 || fixed[(i + polygon.length) % polygon.length]) return { x: 0, y: 0 };
    const k = (smooth * Math.min(chord / 6, side / 3)) / chord;
    return { x: dx * k, y: dy * k };
  };
  return polygon.flatMap((a, i) => {
    const b = at(i + 1);
    const side = Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
    const from = handle(i, side);
    const to = handle(i + 1, side);
    const straight = from.x === 0 && from.y === 0 && to.x === 0 && to.y === 0;
    const pieces = straight ? 1 : Math.min(MAX_PIECES, Math.max(1, Math.ceil(side / PIECE)));
    return Array.from({ length: pieces }, (_, n) => {
      const t = n / pieces;
      const u = 1 - t;
      const bend = (p0: number, h0: number, h1: number, p1: number) =>
        u * u * u * p0 + 3 * u * u * t * (p0 + h0) + 3 * u * t * t * (p1 - h1) + t * t * t * p1;
      return n === 0 ? a : { x: bend(a.x, from.x, to.x, b.x), y: bend(a.y, from.y, to.y, b.y) };
    });
  });
}

/** The outline of an ellipse as a polygon, or of the straight or smooth polygon a region gives. */
function outlinePoints(region: PolygonRegion | EllipseRegion, canvas: Painting["canvas"]): Point[] {
  const { width, height } = canvas;
  if ("points" in region) {
    const corners = region.points.map((pt) => ({ x: pt.x * width, y: pt.y * height }));
    return region.smooth ? smoothed(corners, region.smooth, canvas) : corners;
  }
  const unit = Math.min(width, height);
  const rx = region.rx * unit;
  const ry = region.ry * unit;
  const turn = ((region.angle ?? 0) * Math.PI) / 180;
  const pieces = Math.min(256, Math.max(16, Math.ceil((2 * Math.PI * Math.max(rx, ry)) / PIECE)));
  return Array.from({ length: pieces }, (_, i) => {
    const t = (2 * Math.PI * i) / pieces;
    const x = rx * Math.cos(t);
    const y = ry * Math.sin(t);
    return {
      x: region.cx * width + x * Math.cos(turn) - y * Math.sin(turn),
      y: region.cy * height + x * Math.sin(turn) + y * Math.cos(turn),
    };
  });
}

function resolveArea(p: Painting, regionName: string | undefined): Area {
  const { width, height } = p.canvas;
  const r = regionName === undefined ? undefined : p.regions?.[regionName];
  if (regionName !== undefined && r === undefined)
    throw new Error(`unknown region '${regionName}'`);
  if (r !== undefined && !("w" in r)) {
    const polygon = outlinePoints(r, p.canvas);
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

/** Where a gradient without a place of its own goes: the box around the area, canvas edge or not. */
function fitBox({ rect, polygon }: Area): Rect {
  if (polygon === undefined) return rect;
  const xs = polygon.map((pt) => pt.x);
  const ys = polygon.map((pt) => pt.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Fills the area's rectangle with a gradient. */
function paintGradient(
  ctx: Ctx2D,
  area: Area,
  gradient: Gradient,
  canvas: Painting["canvas"],
): void {
  const { rect } = area;
  const box = fitBox(area);
  const unit = Math.min(canvas.width, canvas.height);
  const cx = gradient.cx === undefined ? box.x + box.w / 2 : gradient.cx * canvas.width;
  const cy = gradient.cy === undefined ? box.y + box.h / 2 : gradient.cy * canvas.height;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(rect.x, rect.y);
  ctx.lineTo(rect.x + rect.w, rect.y);
  ctx.lineTo(rect.x + rect.w, rect.y + rect.h);
  ctx.lineTo(rect.x, rect.y + rect.h);
  ctx.closePath();
  let g: CanvasGradientLike;
  if (gradient.type === "linear") {
    const angle = ((gradient.angle ?? 90) * Math.PI) / 180;
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    // Just long enough for the first and last stops to fall on the corners of the box.
    const half = (Math.abs(ux) * box.w + Math.abs(uy) * box.h) / 2;
    g = ctx.createLinearGradient(cx - ux * half, cy - uy * half, cx + ux * half, cy + uy * half);
  } else {
    // The path is already laid down, so this stretches the circle and not the rectangle.
    ctx.translate(cx, cy);
    ctx.scale(
      gradient.rx === undefined ? box.w / 2 : gradient.rx * unit,
      gradient.ry === undefined ? box.h / 2 : gradient.ry * unit,
    );
    g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  }
  for (const { at, color, opacity = 1 } of [...gradient.stops].sort((m, n) => m.at - n.at)) {
    const alpha = Math.round(opacity * 255)
      .toString(16)
      .padStart(2, "0");
    g.addColorStop(at, `${color}${alpha}`);
  }
  ctx.fillStyle = g;
  ctx.fill();
  ctx.restore();
}

/** Paints a fill or a glaze over the area's rectangle. */
function wash(ctx: Ctx2D, area: Area, op: FillOp | GlazeOp, canvas: Painting["canvas"]): void {
  const { rect } = area;
  ctx.globalAlpha = op.opacity ?? 1;
  if (op.gradient !== undefined) {
    paintGradient(ctx, area, op.gradient, canvas);
    return;
  }
  if (op.op === "fill" && op.colorTo !== undefined && op.color !== undefined) {
    const g = ctx.createLinearGradient(0, rect.y, 0, rect.y + rect.h);
    g.addColorStop(0, op.color);
    g.addColorStop(1, op.colorTo);
    ctx.fillStyle = g;
  } else {
    ctx.fillStyle = op.color;
  }
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
}

/** Eases a fade: a straight ramp shows a line where it begins. */
const smoothstep = (k: number) => k * k * (3 - 2 * k);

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
  sheet.ctx.translate(-x, -y);
  wash(sheet.ctx, area, { ...op, opacity: 1 }, canvas);
  const img = sheet.ctx.getImageData(0, 0, w, h);
  keepMap(area, feather, canvas).forEach((k, i) => {
    // The stops of a gradient may be see-through already.
    const alpha = i * 4 + 3;
    img.data[alpha] = Math.round((img.data[alpha] ?? 0) * smoothstep(k));
  });
  sheet.ctx.putImageData(img, 0, 0);
  ctx.globalAlpha = op.opacity ?? 1;
  ctx.drawImage(sheet.image as never, x, y);
}

const LENGTH = { short: 0.02, medium: 0.06, long: 0.15 } as const;
const WIDTH = { fine: 0.003, medium: 0.008, broad: 0.02 } as const;
const DENSITY = { low: 0.4, medium: 1, high: 2.5 } as const;
const ANGLE = { horizontal: 0, vertical: Math.PI / 2, diagonal: -Math.PI / 4, outline: 0 } as const;

type Side = readonly [Point, Point];

/**
 * The sides of an area that count as its outline. Sides along the canvas edge do not: the picture
 * is cut there, so paint must reach them in full.
 */
function outlineOf(area: Area, canvas: Painting["canvas"]): Side[] {
  const { x, y, w, h } = area.rect;
  const corners = area.polygon ?? [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  return corners
    .map((a, i) => [a, corners[(i + 1) % corners.length] ?? a] as const)
    .filter(([a, b]) => !onCanvasEdge(a, b, canvas));
}

function distanceTo([a, b]: Side, x: number, y: number): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t =
    length2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / length2));
  return Math.sqrt((x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2);
}

const TILE = 16;

/**
 * Distance from each pixel centre of `box` to the nearest side, at most `limit`. Works tile by
 * tile: a side much farther from a tile's centre than the nearest one cannot be the nearest to any
 * pixel in it, so each pixel is measured against a few sides instead of all of them.
 */
function distanceMap(sides: readonly Side[], box: Rect, limit: number): Float32Array {
  const map = new Float32Array(box.w * box.h).fill(limit);
  for (let top = 0; top < box.h; top += TILE) {
    for (let left = 0; left < box.w; left += TILE) {
      const right = Math.min(box.w, left + TILE);
      const bottom = Math.min(box.h, top + TILE);
      const cx = box.x + (left + right) / 2;
      const cy = box.y + (top + bottom) / 2;
      const reach = Math.hypot(right - left, bottom - top) / 2;
      const fromCentre = sides.map((side) => distanceTo(side, cx, cy));
      const nearest = fromCentre.reduce((m, d) => Math.min(m, d), Number.POSITIVE_INFINITY);
      if (nearest - reach >= limit) continue;
      const near = sides.filter((_, i) => (fromCentre[i] ?? 0) <= nearest + 2 * reach);
      for (let row = top; row < bottom; row++) {
        for (let col = left; col < right; col++) {
          let d = limit;
          for (const side of near)
            d = Math.min(d, distanceTo(side, box.x + col + 0.5, box.y + row + 0.5));
          map[row * box.w + col] = d;
        }
      }
    }
  }
  return map;
}

/** For each pixel of `box`, 1 when its centre is inside the polygon and 0 when it is not. */
function insideMask(polygon: readonly Point[], box: Rect): Uint8Array {
  const mask = new Uint8Array(box.w * box.h);
  for (let row = 0; row < box.h; row++) {
    for (const [s, e] of insideSpans(polygon, box.y + row)) {
      const from = Math.max(0, s - box.x);
      const to = Math.min(box.w, e - box.x);
      if (to > from) mask.fill(1, row * box.w + from, row * box.w + to);
    }
  }
  return mask;
}

/**
 * How much of the paint is kept at each pixel of the area's rectangle (for marks, how likely one
 * centred there is): 0 outside, rising from the outline to 1 at `feather` pixels inside. An area
 * too narrow for that reaches 1 where it is deepest, so its middle is still painted in full.
 */
export function keepMap(area: Area, feather: number, canvas: Painting["canvas"]): Float32Array {
  const { rect, polygon } = area;
  const inside = polygon === undefined ? undefined : insideMask(polygon, rect);
  const map =
    feather > 0
      ? distanceMap(outlineOf(area, canvas), rect, feather)
      : new Float32Array(rect.w * rect.h).fill(1);
  let deepest = 0;
  map.forEach((d, i) => {
    if (inside !== undefined && inside[i] === 0) map[i] = 0;
    else if (d > deepest) deepest = d;
  });
  if (deepest > 0) for (let i = 0; i < map.length; i++) map[i] = (map[i] ?? 0) / deepest;
  return map;
}

/** Picks random points in an area, each pixel as often as its value in `keep` says. */
function pointPicker(area: Area, keep: Float32Array, rng: Rng): () => Point {
  const { rect, polygon } = area;
  const rows = new Float64Array(rect.h);
  let total = 0;
  for (let row = 0; row < rect.h; row++) {
    let sum = 0;
    for (let i = row * rect.w; i < (row + 1) * rect.w; i++) sum += keep[i] ?? 0;
    rows[row] = sum;
    total += sum;
  }
  /** Index whose share of the running sum holds `at`; the last one with a share if rounding overshoots. */
  const find = (weights: Float64Array | Float32Array, at: number): number => {
    let last = 0;
    let left = at;
    for (let i = 0; i < weights.length; i++) {
      const weight = weights[i] ?? 0;
      if (weight === 0) continue;
      if (left < weight) return i;
      left -= weight;
      last = i;
    }
    return last;
  };
  return () => {
    const [a, b, c, d] = [rng(), rng(), rng(), rng()] as const;
    // A sliver between pixel centres holds no pixel; its corners stand in for it.
    if (total === 0) return polygon?.[Math.floor(a * polygon.length)] ?? { x: rect.x, y: rect.y };
    const row = find(rows, a * total);
    const line = keep.subarray(row * rect.w, (row + 1) * rect.w);
    const col = find(line, b * (rows[row] ?? 0));
    return { x: rect.x + col + c, y: rect.y + row + d };
  };
}

function scatter(
  ctx: Ctx2D,
  area: Area,
  op: ScatterOp,
  rng: Rng,
  canvas: Painting["canvas"],
): void {
  const unit = Math.min(canvas.width, canvas.height);
  const pick = pointPicker(area, keepMap(area, (op.feather ?? 0) * unit, canvas), rng);
  ctx.globalAlpha = op.opacity ?? 1;
  for (let i = 0; i < op.count; i++) {
    const scale = op.size * unit * (1 + (rng() - 0.5) * 2 * (op.sizeJitter ?? 0.3));
    const turn = (op.angle ?? 0) + (rng() - 0.5) * 360 * (op.angleJitter ?? 1);
    const color = op.palette[Math.floor(rng() * op.palette.length)] ?? op.palette[0];
    const { x, y } = pick();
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
  }
}

/**
 * Paints feathered strokes over a polygon. They may cross the outline, but fade out within
 * `feather` pixels of it, so that a small feather looks almost like the clipped, hard edge.
 */
function softStrokes(
  ctx: Ctx2D,
  area: Area & { polygon: Point[] },
  op: StrokeOp,
  rng: Rng,
  feather: number,
  canvas: Painting["canvas"],
): void {
  const { rect, polygon } = area;
  const margin = Math.ceil(feather);
  const x = Math.max(0, rect.x - margin);
  const y = Math.max(0, rect.y - margin);
  const w = Math.min(canvas.width, rect.x + rect.w + margin) - x;
  const h = Math.min(canvas.height, rect.y + rect.h + margin) - y;
  const box = { x, y, w, h };
  const sheet = newSheet(w, h);
  sheet.ctx.translate(-x, -y);
  strokes(sheet.ctx, area, op, rng, canvas);
  const img = sheet.ctx.getImageData(0, 0, w, h);
  const inside = insideMask(polygon, box);
  distanceMap(outlineOf(area, canvas), box, feather).forEach((d, i) => {
    if (inside[i] === 1) return;
    const alpha = i * 4 + 3;
    img.data[alpha] = Math.round((img.data[alpha] ?? 0) * smoothstep(1 - d / feather));
  });
  sheet.ctx.putImageData(img, 0, 0);
  ctx.globalAlpha = 1;
  ctx.drawImage(sheet.image as never, x, y);
}

/**
 * The direction, in radians, in which the outline runs near a point. Every part of the outline
 * counts by the inverse square of its distance, so the direction turns gradually between two sides
 * instead of flipping halfway. Directions are averaged at twice their angle: a side has no front.
 */
export function outlineDirection(sides: readonly Side[]): (x: number, y: number) => number {
  const lines = sides.flatMap(([a, b]) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.sqrt(dx * dx + dy * dy);
    if (length === 0) return [];
    const ux = dx / length;
    const uy = dy / length;
    return [{ x: a.x, y: a.y, ux, uy, length, cos2: ux * ux - uy * uy, sin2: 2 * ux * uy }];
  });
  return (x, y) => {
    let cos = 0;
    let sin = 0;
    for (const l of lines) {
      const along = (l.x - x) * l.ux + (l.y - y) * l.uy;
      const mid = along + l.length / 2;
      const across = (l.x - x) * l.uy - (l.y - y) * l.ux;
      const far2 = mid * mid + across * across;
      // Most sides of a curve are short and far off: there the middle stands in for the whole side.
      if (far2 > 4 * l.length * l.length) {
        cos += (l.length / far2) * l.cos2;
        sin += (l.length / far2) * l.sin2;
        continue;
      }
      const off = Math.max(0.5, Math.abs(across));
      // The integral of 1 / distance^2 over the side.
      const pull = (Math.atan((along + l.length) / off) - Math.atan(along / off)) / off;
      cos += pull * l.cos2;
      sin += pull * l.sin2;
    }
    return Math.atan2(sin, cos) / 2;
  };
}

/** Length in pixels of one straight piece of a stroke that follows an outline. */
const BEND = 5;

/** A stroke of length `l` centred on (x, y) that follows `direction`, turned by `turn` from it. */
function bentStroke(
  direction: (x: number, y: number) => number,
  { x, y }: Point,
  l: number,
  turn: number,
): Point[] {
  const pieces = Math.max(1, Math.ceil(l / 2 / BEND));
  const step = l / 2 / pieces;
  const half = (way: 1 | -1): Point[] => {
    const start = direction(x, y) + turn;
    let ux = Math.cos(start) * way;
    let uy = Math.sin(start) * way;
    let at = { x, y };
    return Array.from({ length: pieces }, () => {
      // Looks half a step ahead, or strokes around a small circle would spiral outwards.
      const angle = direction(at.x + (ux * step) / 2, at.y + (uy * step) / 2) + turn;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const front = cos * ux + sin * uy < 0 ? -1 : 1;
      ux = cos * front;
      uy = sin * front;
      at = { x: at.x + ux * step, y: at.y + uy * step };
      return at;
    });
  };
  return [...half(-1).reverse(), { x, y }, ...half(1)];
}

function strokes(ctx: Ctx2D, area: Area, op: StrokeOp, rng: Rng, canvas: Painting["canvas"]): void {
  const { rect } = area;
  const unit = Math.min(canvas.width, canvas.height);
  const keep = op.feather ? keepMap(area, op.feather * unit, canvas) : undefined;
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
  ctx.lineJoin = "round";
  const sides = op.dir === "outline" ? outlineOf(area, canvas) : [];
  // The whole canvas has no outline to follow; its strokes stay horizontal.
  const direction = sides.length > 0 ? outlineDirection(sides) : undefined;
  for (let i = 0; i < count; i++) {
    const dir = op.dir ?? "horizontal";
    const base = dir === "random" ? rng() * Math.PI : ANGLE[dir];
    const turn = (rng() - 0.5) * jitter * Math.PI;
    const angle = base + turn;
    const cx = rect.x + rng() * rect.w;
    const cy = rect.y + rng() * rect.h;
    const l = len * (0.6 + rng() * 0.8);
    const dx = (Math.cos(angle) * l) / 2;
    const dy = (Math.sin(angle) * l) / 2;
    ctx.strokeStyle = op.palette[Math.floor(rng() * op.palette.length)] ?? op.palette[0];
    // Drawn only with a feather, so hard-edged strokes keep the random numbers they always had.
    if (keep !== undefined) {
      const pixel = Math.floor(cy - rect.y) * rect.w + Math.floor(cx - rect.x);
      if (rng() >= (keep[pixel] ?? 0)) continue;
    }
    const path =
      direction === undefined
        ? [
            { x: cx - dx, y: cy - dy },
            { x: cx + dx, y: cy + dy },
          ]
        : bentStroke(direction, { x: cx, y: cy }, l, turn);
    ctx.beginPath();
    path.forEach((pt, n) => {
      if (n === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    });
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
  const inside = polygon === undefined ? undefined : insideMask(polygon, rect);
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

/** Corners of the joint between two pieces of a line; more than needed below a few pixels. */
const JOINT = 16;

/**
 * Fills one line of a script op: a band for each piece and a disc where two pieces meet, all wound
 * the same way in one path, so that they join into one shape without seams or holes in the bends.
 */
function taperedLine(ctx: Ctx2D, line: readonly number[], unit: number): void {
  const at = (i: number) => ({
    x: (line[i * 3 + 1] ?? 0) * unit,
    y: (line[i * 3 + 2] ?? 0) * unit,
    r: ((line[i * 3 + 3] ?? 0) * unit) / 2,
  });
  const count = (line.length - 1) / 3;
  ctx.beginPath();
  for (let i = 1; i < count; i++) {
    const a = at(i - 1);
    const b = at(i);
    const length = Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
    if (length > 0) {
      const nx = (b.y - a.y) / length;
      const ny = -(b.x - a.x) / length;
      ctx.moveTo(a.x + nx * a.r, a.y + ny * a.r);
      ctx.lineTo(b.x + nx * b.r, b.y + ny * b.r);
      ctx.lineTo(b.x - nx * b.r, b.y - ny * b.r);
      ctx.lineTo(a.x - nx * a.r, a.y - ny * a.r);
      ctx.closePath();
    }
    if (i === count - 1 || b.r === 0) continue;
    for (let k = 0; k < JOINT; k++) {
      const turn = (2 * Math.PI * k) / JOINT;
      const x = b.x + b.r * Math.cos(turn);
      const y = b.y + b.r * Math.sin(turn);
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
  ctx.fill();
}

/** Draws what the code of a script op returned. The code itself is never run here (ADR 0008). */
function scriptLines(ctx: Ctx2D, op: ScriptOp, canvas: Painting["canvas"]): void {
  const { drawn, palette, opacity = 1 } = op;
  if (drawn === undefined) throw new Error("a script op has not been run: 'drawn' is missing");
  const unit = Math.min(canvas.width, canvas.height);
  const draw = (to: Ctx2D) => {
    for (const line of drawn) {
      to.fillStyle = palette[line[0] ?? 0] ?? palette[0];
      taperedLine(to, line, unit);
    }
  };
  ctx.save();
  if (opacity === 1) {
    ctx.globalAlpha = 1;
    draw(ctx);
  } else {
    // On a sheet of its own, so that lines that overlap do not add up.
    const sheet = newSheet(canvas.width, canvas.height);
    draw(sheet.ctx);
    ctx.globalAlpha = opacity;
    ctx.drawImage(sheet.image as never, 0, 0);
  }
  ctx.restore();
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
/**
 * Draws a text op. The ops painted inside the letters share `rng`, unless `inner` gives the stream
 * each one starts on, which an export at another size uses to start them where they start at the
 * painting's own size.
 */
export function drawText(
  ctx: Ctx2D,
  p: Painting,
  op: TextOp,
  rng: Rng,
  inner?: (index: number) => Rng,
): void {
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
  op.paint.forEach((o, i) => {
    paintArea(
      sheet.ctx,
      p,
      o,
      o.region === undefined ? { rect } : resolveArea(p, o.region),
      inner?.(i) ?? rng,
    );
  });
  ctx.drawImage(sheet.image as never, 0, 0);
}

/** Paints an op on a sheet of its own and mixes that into the picture once. */
function paintBlended(
  ctx: Ctx2D,
  p: Painting,
  op: Exclude<Op, TextOp | NoiseOp | ScriptOp>,
  area: Area,
  rng: Rng,
): void {
  const { width, height } = p.canvas;
  const sheet = newSheet(width, height);
  paintArea(sheet.ctx, p, { ...op, blend: "normal" }, area, rng);
  const mix = () => {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = op.blend as GlobalCompositeOperation;
    ctx.drawImage(sheet.image as never, 0, 0);
    ctx.restore();
  };
  if (ctx.globalCompositeOperation !== "source-atop") {
    mix();
    return;
  }
  // Inside letters. A blend mode takes the place of "source-atop", which keeps paint in them, and
  // mixes only in part where they are see-through, at their edges. So the letters are made solid
  // for the mixing, and their shape is put back afterwards.
  const letters = ctx.getImageData(0, 0, width, height);
  const shape = letters.data.filter((_, i) => i % 4 === 3);
  shape.forEach((alpha, i) => {
    if (alpha > 0) letters.data[i * 4 + 3] = 255;
  });
  ctx.putImageData(letters, 0, 0);
  mix();
  const mixed = ctx.getImageData(0, 0, width, height);
  shape.forEach((alpha, i) => {
    mixed.data[i * 4 + 3] = alpha;
  });
  ctx.putImageData(mixed, 0, 0);
}

/** Paints one op that is not text over an area. */
function paintArea(
  ctx: Ctx2D,
  p: Painting,
  op: Exclude<Op, TextOp | ScriptOp>,
  area: Area,
  rng: Rng,
): void {
  if (op.op !== "noise" && op.blend !== undefined && op.blend !== "normal") {
    paintBlended(ctx, p, op, area, rng);
    return;
  }
  const { rect } = area;
  ctx.save();
  // Noise and soft edges mask themselves. Scattered shapes may cross the outline.
  const clipped = op.op !== "noise" && op.op !== "scatter" && !op.feather;
  const unit = Math.min(p.canvas.width, p.canvas.height);
  if (area.polygon !== undefined && clipped) clipTo(ctx, area.polygon);
  switch (op.op) {
    case "fill":
    case "glaze":
      if (op.feather) softFill(ctx, area, op, op.feather * unit, p.canvas);
      else wash(ctx, area, op, p.canvas);
      break;
    case "stroke":
      if (op.feather && area.polygon !== undefined)
        softStrokes(ctx, { rect, polygon: area.polygon }, op, rng, op.feather * unit, p.canvas);
      else strokes(ctx, area, op, rng, p.canvas);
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

/** An Rng that counts how many numbers it has given. */
function counting(rng: Rng): { rng: Rng; used: () => number } {
  let n = 0;
  return {
    rng: () => {
      n++;
      return rng();
    },
    used: () => n,
  };
}

/**
 * Where each op inside the letters starts on the text op's stream when the painting is drawn at
 * its own size. The ops inside share one stream, and how many numbers an op takes depends on the
 * size (noise takes one per pixel), so at another size every op after the first would start
 * elsewhere and paint something else. Drawn once at the own size on a sheet, only to count.
 */
function innerStarts(p: Painting, op: TextOp, seed: number, at: Painting["canvas"]): number[] {
  const own: Painting = { ...p, canvas: at };
  const sheet = newSheet(at.width, at.height);
  const count = counting(createRng(seed));
  const starts: number[] = [];
  drawText(sheet.ctx, own, op, count.rng, (i) => {
    starts[i] = count.used();
    return count.rng;
  });
  return starts;
}

function applyOp(ctx: Ctx2D, p: Painting, op: Op, seed: number, own?: Painting["canvas"]): void {
  if (op.op === "script") {
    scriptLines(ctx, op, p.canvas);
    return;
  }
  const rng = createRng(seed);
  if (op.op !== "text") {
    paintArea(ctx, p, op, resolveArea(p, op.region), rng);
    return;
  }
  const resized =
    own !== undefined &&
    (own.width !== p.canvas.width || own.height !== p.canvas.height) &&
    (op.paint?.length ?? 0) > 1;
  const starts = resized ? innerStarts(p, op, seed, own) : undefined;
  const inner =
    starts === undefined
      ? undefined
      : (i: number) => {
          const at = createRng(seed);
          for (let n = 0; n < (starts[i] ?? 0); n++) at();
          return at;
        };
  ctx.save();
  drawText(ctx, p, op, rng, inner);
  ctx.restore();
}

/**
 * Renders a validated painting. Each op gets its own RNG stream derived from
 * (seed, layer id, op index), so editing one layer never changes the strokes of another.
 */
export function render(ctx: Ctx2D, p: Painting, opts: RenderOptions = {}): void {
  renderPartial(ctx, p, () => true, opts);
}

/** How a render may differ from the picture the harness keeps, for exporting it. */
export interface RenderOptions {
  /** False leaves out the white ground, so what no layer paints stays transparent. */
  background?: boolean;
  /** Layers left out. The others keep their strokes: each op has its own random stream. */
  omit?: readonly string[];
  /**
   * The canvas the painting was made for, when it is drawn at another size for an export. Ops
   * painted inside letters then start on their random streams where they do at that size.
   */
  ownCanvas?: Painting["canvas"];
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
  opts: RenderOptions = {},
): void {
  if (opts.background !== false) {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, p.canvas.width, p.canvas.height);
    ctx.restore();
  }
  const omitted = new Set(opts.omit ?? []);
  for (const layer of p.layers) {
    if (omitted.has(layer.id)) continue;
    layer.ops.forEach((op, i) => {
      if (shown(layer.id, i))
        applyOp(ctx, p, op, deriveSeed(p.canvas.seed, layer.id, i), opts.ownCanvas);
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
