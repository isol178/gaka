import { createHash } from "node:crypto";
import type { Painting } from "@gaka/dsl";
import { createCanvas } from "@napi-rs/canvas";
import { registerFonts } from "./fonts.ts";
import { type Ctx2D, render, useSheets } from "./render.ts";

export { fontPath, registerFonts } from "./fonts.ts";
export { type TextReport, textErrors, textReport } from "./text-check.ts";

useSheets((width, height) => {
  const image = createCanvas(width, height);
  return { image, ctx: image.getContext("2d") as unknown as Ctx2D };
});

/** Renderer identity recorded with every eval result (the concept pins one renderer for evals). */
export const RENDERER_ID = "napi-rs-canvas";

export interface RenderOutput {
  png: Buffer;
  rgba: Uint8ClampedArray;
  /** sha256 of raw RGBA pixels: stable across PNG encoder settings. */
  pixelHash: string;
}

export function renderPainting(p: Painting): RenderOutput {
  if (p.layers.some((l) => l.ops.some((o) => o.op === "text"))) registerFonts();
  const canvas = createCanvas(p.canvas.width, p.canvas.height);
  const ctx = canvas.getContext("2d");
  render(ctx as unknown as Ctx2D, p);
  const rgba = ctx.getImageData(0, 0, p.canvas.width, p.canvas.height).data;
  return {
    png: canvas.toBuffer("image/png"),
    rgba,
    pixelHash: createHash("sha256").update(rgba).digest("hex"),
  };
}
