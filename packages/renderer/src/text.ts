// Text layout: line breaking and placement for the text op. The model gives the words, a frame and
// a size; it never works out line positions. Runs in Node and in the browser, so measuring is left
// to the caller's context.
import type { TextOp } from "@gaka/dsl";

/**
 * The fonts, by the name the DSL uses. `pnpm fonts` downloads the files. Family names are our own, so a font of the same
 * name installed on the computer is never picked up instead.
 */
export const FONTS = {
  sans: { family: "Gaka Sans", file: "NotoSansJP-Medium.otf" },
  serif: { family: "Gaka Serif", file: "NotoSerifJP-Medium.otf" },
  heavy: { family: "Gaka Heavy", file: "DelaGothicOne-Regular.ttf" },
  hand: { family: "Gaka Hand", file: "YuseiMagic-Regular.ttf" },
} as const satisfies Record<TextOp["font"], { family: string; file: string }>;

/** Distance between baselines, in ems. */
const LINE_HEIGHT = 1.3;
/** Middle of the em box down to the baseline, in ems: 0.88 above and 0.12 below in Japanese fonts. */
export const MIDDLE_TO_BASELINE = 0.38;

/** Characters that may not start a line, and those that may not end one (行頭・行末禁則). */
const NO_START = new Set(
  "、。，．・：；？！゛゜ヽヾゝゞ々ー）］｝〕〉》」』】〙〗〟’”»ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ‐゠–〜～…‥％‰℃,.:;?!)]}%",
);
const NO_END = new Set("（［｛〔〈《「『【〘〖〝‘“«([{");

/** A run of characters from alphabets that break at spaces, kept whole. */
const WORD = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}0-9!-/:-@[-`{-~’]+$/u;

/** Splits text into characters, each with the combining marks that follow it (e + ´, か + ゛). */
const characters = (text: string): string[] => text.match(/[\s\S]\p{M}*/gu) ?? [];

/** Splits one paragraph into pieces that a line may break between. */
export function breakUnits(text: string): string[] {
  const units: string[] = [];
  let prev = "";
  for (const ch of characters(text)) {
    const last = units.at(-1);
    const joined =
      last !== undefined &&
      ch !== " " &&
      prev !== " " &&
      (NO_START.has(ch) || NO_END.has(prev) || (WORD.test(prev) && WORD.test(ch)));
    if (joined) units[units.length - 1] = last + ch;
    else units.push(ch);
    prev = ch;
  }
  return units;
}

/** Characters a `letters` entry applies to: everything but spaces. */
const countLetters = (s: string): number => characters(s).filter((c) => c.trim() !== "").length;

/**
 * Breaks text into lines no wider than `max`. A single piece wider than that keeps its own line.
 * `width` also gets how many letters come before the line, because `letters` makes them differ.
 */
export function breakLines(
  text: string,
  max: number,
  width: (s: string, lettersBefore: number) => number,
): string[] {
  const lines: string[] = [];
  let before = 0;
  const end = (line: string) => {
    lines.push(line.trimEnd());
    before += countLetters(line);
  };
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const unit of breakUnits(paragraph)) {
      if (line.trim() !== "" && width((line + unit).trimEnd(), before) > max) {
        end(line);
        line = unit === " " ? "" : unit;
      } else line += unit;
    }
    end(line);
  }
  return lines;
}

/** Size of a string in the op's font, in pixels, as the canvas measures it (TextMetrics). */
export interface Measured {
  width: number;
  /** How far the ink reaches from the start of the baseline. Left is positive to the left. */
  actualBoundingBoxLeft: number;
  actualBoundingBoxRight: number;
  actualBoundingBoxAscent: number;
  actualBoundingBoxDescent: number;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A piece of text drawn in one go: a whole line, or one character when `letters` is set. */
export interface Glyph {
  text: string;
  /** Centre of its em box, in pixels. */
  x: number;
  y: number;
  /** Width before scaling. */
  width: number;
  scale: number;
  /** Radians, clockwise. */
  rotate: number;
  /**
   * Its em box together with its ink, around its centre and before scaling and turning. Latin
   * letters reach out of the em box: g and y below it, Å above it.
   */
  reach: Box;
}

export interface TextLine {
  text: string;
  glyphs: Glyph[];
  /** Box around the reach of the line's glyphs, turned and moved as they are. */
  box: Box;
}

export interface TextLayout {
  lines: TextLine[];
  /** Font size in pixels. */
  size: number;
  /** Box around all lines. */
  box: Box;
  /** Whether the block stays inside its frame. */
  fits: boolean;
}

export const fontOf = (op: TextOp, size: number): string => `${size}px "${FONTS[op.font].family}"`;

function around(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}

function reachOf(m: Measured, size: number): Box {
  const left = -m.width / 2;
  const baseline = size * MIDDLE_TO_BASELINE;
  const x = Math.min(left, left - m.actualBoundingBoxLeft);
  const y = Math.min(-size / 2, baseline - m.actualBoundingBoxAscent);
  return {
    x,
    y,
    w: Math.max(-left, left + m.actualBoundingBoxRight) - x,
    h: Math.max(size / 2, baseline + m.actualBoundingBoxDescent) - y,
  };
}

/** The box around a glyph as it is drawn: scaled, turned and in its place. */
function placed(g: Glyph): Box {
  const [cos, sin] = [Math.cos(g.rotate), Math.sin(g.rotate)];
  const { x, y, w, h } = g.reach;
  const corners = [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h],
  ].map(([cx = 0, cy = 0]) => ({
    x: g.x + g.scale * (cx * cos - cy * sin),
    y: g.y + g.scale * (cx * sin + cy * cos),
    w: 0,
    h: 0,
  }));
  return around(corners);
}

/** Sets one line from x = 0, with its middle at y = 0. */
function setLine(
  text: string,
  lettersBefore: number,
  letters: TextOp["letters"],
  size: number,
  measure: (s: string) => Measured,
): TextLine {
  const glyphs: Glyph[] = [];
  if (letters === undefined) {
    const m = measure(text);
    const { width } = m;
    const reach = reachOf(m, size);
    glyphs.push({ text, x: width / 2, y: 0, width, scale: 1, rotate: 0, reach });
  } else {
    let x = 0;
    let n = lettersBefore;
    for (const ch of characters(text)) {
      const blank = ch.trim() === "";
      const { scale = 1, rotate = 0, shift = 0 } = blank ? {} : (letters[n % letters.length] ?? {});
      const m = measure(ch);
      const { width } = m;
      const y = shift * size;
      if (!blank) {
        const turn = (rotate * Math.PI) / 180;
        const reach = reachOf(m, size);
        glyphs.push({ text: ch, x: x + (width * scale) / 2, y, width, scale, rotate: turn, reach });
        n++;
      }
      x += width * scale;
    }
  }
  const boxes = glyphs.map(placed);
  // An empty line (two newlines in a row) still takes its height.
  return {
    text,
    glyphs,
    box: boxes.length > 0 ? around(boxes) : { x: 0, y: -size / 2, w: 0, h: size },
  };
}

function move(line: TextLine, dx: number, dy: number): TextLine {
  return {
    ...line,
    glyphs: line.glyphs.map((g) => ({ ...g, x: g.x + dx, y: g.y + dy })),
    box: { ...line.box, x: line.box.x + dx, y: line.box.y + dy },
  };
}

/** Lays text out in its frame. `measure` sizes a string in the op's font at `size`. */
export function layoutText(
  op: TextOp,
  frame: Box,
  size: number,
  measure: (s: string) => Measured,
): TextLayout {
  const set = (s: string, before: number) => setLine(s, before, op.letters, size, measure);
  const texts = breakLines(op.text, frame.w + 0.5, (s, before) => set(s, before).box.w);
  const pitch = LINE_HEIGHT * size * Math.max(1, ...(op.letters ?? []).map((l) => l.scale ?? 1));
  let before = 0;
  const rows = texts.map((text, i) => {
    const line = set(text, before);
    before += countLetters(text);
    return move(line, 0, i * pitch);
  });
  const block = around(rows.map((l) => l.box));
  const spare = { left: 0, center: 0.5, right: 1 }[op.align ?? "left"];
  const above = { top: 0, middle: 0.5, bottom: 1 }[op.valign ?? "top"];
  const dy = frame.y + (frame.h - block.h) * above - block.y;
  const lines = rows.map((l) => move(l, frame.x + (frame.w - l.box.w) * spare - l.box.x, dy));
  const box = around(lines.map((l) => l.box));
  return { lines, size, box, fits: box.w <= frame.w + 0.5 && box.h <= frame.h + 0.5 };
}
