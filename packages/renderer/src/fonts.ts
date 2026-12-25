// The font files downloaded by `pnpm fonts` (Node only): registering them and knowing which characters they have.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GlobalFonts } from "@napi-rs/canvas";
import { FONTS } from "./text.ts";

type FontName = keyof typeof FONTS;

export const fontPath = (name: FontName): string =>
  fileURLToPath(new URL(`../fonts/${FONTS[name].file}`, import.meta.url));

let registered = false;

/**
 * Makes the fonts available to every canvas. They are read on the first call only. A missing file
 * is an error: the canvas would silently draw the text in a font installed on the computer.
 */
export function registerFonts(): void {
  if (registered) return;
  for (const name of Object.keys(FONTS) as FontName[]) {
    if (!existsSync(fontPath(name)))
      throw new Error(`font ${FONTS[name].file} is missing; run \`pnpm fonts\` to download it`);
    if (GlobalFonts.registerFromPath(fontPath(name), FONTS[name].family) === null)
      throw new Error(`cannot load the font ${FONTS[name].file}`);
  }
  registered = true;
}

/** Reads the ranges of characters a font has from its cmap table (formats 4 and 12). */
function readRanges(file: Buffer): [number, number][] {
  const tables = file.readUInt16BE(4);
  let cmap = -1;
  for (let i = 0; i < tables; i++) {
    const at = 12 + i * 16;
    if (file.toString("latin1", at, at + 4) === "cmap") cmap = file.readUInt32BE(at + 8);
  }
  if (cmap < 0) throw new Error("font has no cmap table");
  const ranges: [number, number][] = [];
  const seen = new Set<number>();
  for (let i = 0; i < file.readUInt16BE(cmap + 2); i++) {
    const at = cmap + file.readUInt32BE(cmap + 4 + i * 8 + 4);
    if (seen.has(at)) continue;
    seen.add(at);
    const format = file.readUInt16BE(at);
    if (format === 12) {
      const groups = file.readUInt32BE(at + 12);
      for (let g = 0; g < groups; g++) {
        const from = at + 16 + g * 12;
        ranges.push([file.readUInt32BE(from), file.readUInt32BE(from + 4)]);
      }
    } else if (format === 4) {
      const segments = file.readUInt16BE(at + 6) / 2;
      for (let s = 0; s < segments; s++) {
        const end = file.readUInt16BE(at + 14 + s * 2);
        const start = file.readUInt16BE(at + 16 + (segments + s) * 2);
        if (start !== 0xffff) ranges.push([start, end]);
      }
    }
  }
  return ranges;
}

const coverage = new Map<FontName, [number, number][]>();

/**
 * Characters of `text` the font does not have. The canvas would take them from a font installed on
 * the computer, so the same painting would look different elsewhere.
 */
export function missingGlyphs(name: FontName, text: string): string[] {
  let ranges = coverage.get(name);
  if (ranges === undefined) {
    ranges = readRanges(readFileSync(fontPath(name)));
    coverage.set(name, ranges);
  }
  const has = (cp: number) => ranges.some(([from, to]) => cp >= from && cp <= to);
  return [...new Set(text)].filter((ch) => ch !== "\n" && !has(ch.codePointAt(0) ?? 0));
}
