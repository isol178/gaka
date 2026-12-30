// What the pages share that draw a painting themselves: its fonts, and how fast a replay goes.
// Runs in the browser; no Node imports.
import type { Painting } from "@gaka/dsl";
import { FONTS } from "@gaka/renderer";

/** Time from one replay frame to the next: 15 a second. An op that takes longer delays the next one. */
export const FRAME_MS = 1000 / 15;

let fonts: Promise<unknown> | undefined;

/** Loads the fonts the first time a painting has text; without them it is drawn in another font. */
export function loadFonts(p: Painting): Promise<unknown> | undefined {
  if (!p.layers.some((l) => l.ops.some((o) => o.op === "text"))) return undefined;
  fonts ??= Promise.all(
    Object.values(FONTS).map(async ({ family, file }) => {
      document.fonts.add(await new FontFace(family, `url(/fonts/${file})`).load());
    }),
  ).catch((err: unknown) => console.error("gaka: cannot load the fonts", err));
  return fonts;
}
