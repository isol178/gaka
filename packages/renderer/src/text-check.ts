// Checks on text that need no model and no picture: what does not fit goes back to the Painter as
// an error; what is hard to read is reported to the Critic as numbers (concept section 9).
import type { Painting, TextOp } from "@gaka/dsl";
import { createCanvas } from "@napi-rs/canvas";
import { missingGlyphs, registerFonts } from "./fonts.ts";
import { type Ctx2D, drawText, placeText, renderPartial } from "./render.ts";
import type { TextLayout } from "./text.ts";

interface Placed {
  layer: string;
  /** Index in the layer, and the layer's index in the painting. */
  op: number;
  at: number;
  text: TextOp;
}

function textOps(p: Painting): Placed[] {
  return p.layers.flatMap((l, at) =>
    l.ops.flatMap((o, op) => (o.op === "text" ? [{ layer: l.id, op, at, text: o }] : [])),
  );
}

function context(width: number, height: number): Ctx2D {
  return createCanvas(width, height).getContext("2d") as unknown as Ctx2D;
}

/** Smallest size the schema takes. */
const MIN_SIZE = 0.01;

/** The largest size, to 3 decimals, at which the text fits its frame. */
function largestSize(ctx: Ctx2D, p: Painting, op: TextOp): number {
  let lo = 0;
  let hi = op.size;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (placeText(ctx, p, { ...op, size: mid }).fits) lo = mid;
    else hi = mid;
  }
  return Math.floor(lo * 1000) / 1000;
}

/** Errors for text the renderer cannot set as asked. Written for the model that sent it. */
export function textErrors(p: Painting): string[] {
  const placed = textOps(p);
  if (placed.length === 0) return [];
  registerFonts();
  const ctx = context(1, 1);
  return placed.flatMap(({ at, op, text }) => {
    const where = `/layers/${at}/ops/${op}`;
    const missing = missingGlyphs(text.font, text.text);
    if (missing.length > 0) {
      return [
        `${where}/text: the ${text.font} font has no glyph for ${missing
          .map((c) => JSON.stringify(c))
          .join(", ")}; use other characters`,
      ];
    }
    const layout = placeText(ctx, p, text);
    if (layout.fits) return [];
    const size = largestSize(ctx, p, text);
    const advice =
      size < MIN_SIZE
        ? "use a larger region or fewer words"
        : `use size ${size} or less, or a larger region`;
    return [
      `${where}: ${JSON.stringify(text.text)} does not fit region '${text.region}' at size ${text.size} ` +
        `(${layout.lines.length} lines); ${advice}`,
    ];
  });
}

/** WCAG relative luminance of an sRGB pixel. */
function luminance(d: ArrayLike<number>, i: number): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(d[i] ?? 0) + 0.7152 * lin(d[i + 1] ?? 0) + 0.0722 * lin(d[i + 2] ?? 0);
}

export interface TextReport {
  layer: string;
  text: string;
  lines: number;
  /** Font size in pixels. */
  px: number;
  /**
   * WCAG contrast ratio (1 to 21) between the letters and what is behind them, in the worst tenth
   * of the letters. About 1 when something painted later covers the text. Soft edges are taken out,
   * so thin or small letters count by their color.
   */
  contrast: number;
  /** Texts with other words whose lines run into this one's. */
  overlaps: string[];
}

const pixels = (ctx: Ctx2D, p: Painting) =>
  ctx.getImageData(0, 0, p.canvas.width, p.canvas.height).data;

function linesMeet(a: TextLayout, b: TextLayout): boolean {
  return a.lines.some(({ box: m }) =>
    b.lines.some(
      ({ box: n }) => m.x < n.x + n.w && n.x < m.x + m.w && m.y < n.y + n.h && n.y < m.y + m.h,
    ),
  );
}

/** Whether two texts are the same words almost in the same place: one is the other's shadow. */
function isPair(a: Placed, b: Placed, at: TextLayout, bt: TextLayout): boolean {
  const near = Math.max(at.size, bt.size) / 2;
  return (
    a.text.text === b.text.text &&
    Math.abs(at.box.x - bt.box.x) < near &&
    Math.abs(at.box.y - bt.box.y) < near
  );
}

/**
 * Measures every text of a painting, in painting order. Empty when there is none. The lower one of
 * a pair (a shadow or an outline) is left out: it is not there to be read.
 */
export function textReport(p: Painting): TextReport[] {
  const placed = textOps(p);
  if (placed.length === 0) return [];
  registerFonts();
  const { width, height } = p.canvas;
  const full = context(width, height);
  renderPartial(full, p, () => true);
  const withText = pixels(full, p);
  const layouts = placed.map((t) => placeText(full, p, t.text));
  return placed.flatMap((t, n) => {
    const layout = layouts[n] as TextLayout;
    const pairedWith = (o: Placed, m: number) => isPair(t, o, layout, layouts[m] as TextLayout);
    if (placed.some((o, m) => m > n && pairedWith(o, m))) return [];
    // The picture without this text, and the letters alone: together they give, pixel by pixel, how
    // much the letters stand out in the finished picture, whatever was painted before or after.
    const without = context(width, height);
    renderPartial(without, p, (layer, op) => layer !== t.layer || op !== t.op);
    const behind = pixels(without, p);
    const alone = context(width, height);
    const { paint: _paint, ...plain } = t.text;
    drawText(alone, p, { ...plain, opacity: 1 }, () => 0);
    const letters = pixels(alone, p);
    // Thin letters have no fully covered pixel at this size: take the best covered ones there are,
    // and work out the color a full one would have.
    let most = 0;
    for (let i = 3; i < letters.length; i += 4) most = Math.max(most, letters[i] ?? 0);
    const enough = Math.max(1, Math.min(200, most * 0.7));
    const ratios: number[] = [];
    for (let i = 0; i < letters.length; i += 4) {
      const cover = (letters[i + 3] ?? 0) / 255;
      if (cover * 255 < enough) continue;
      const color = [0, 1, 2].map((k) => {
        const under = behind[i + k] ?? 0;
        return Math.min(255, Math.max(0, under + ((withText[i + k] ?? 0) - under) / cover));
      });
      const a = luminance(color, 0);
      const b = luminance(behind, i);
      ratios.push((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));
    }
    ratios.sort((a, b) => a - b);
    return [
      {
        layer: t.layer,
        text: t.text.text,
        lines: layout.lines.length,
        px: Math.round(layout.size),
        contrast: Math.round((ratios[Math.floor(ratios.length / 10)] ?? 1) * 10) / 10,
        overlaps: placed
          .filter(
            (o, m) => m !== n && !pairedWith(o, m) && linesMeet(layout, layouts[m] as TextLayout),
          )
          .map((o) => o.text.text),
      },
    ];
  });
}
