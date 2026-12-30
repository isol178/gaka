import { createHash } from "node:crypto";
import type { Painting } from "@gaka/dsl";
import { createCanvas, loadImage, SvgExportFlag } from "@napi-rs/canvas";
import { registerFonts } from "./fonts.ts";
import { type Ctx2D, type RenderOptions, render, useSheets } from "./render.ts";

/** A canvas of the kind the pictures are painted on, for painting one frame by frame. */
export { createCanvas } from "@napi-rs/canvas";
export { fontPath, registerFonts } from "./fonts.ts";
export { type Box, contactSheet, sheetLayout } from "./sheet.ts";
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

export type ImageFormat = "png" | "jpeg" | "svg";

export interface ImageOptions extends RenderOptions {
  format: ImageFormat;
  /** The size of the image. Positions and brush widths follow the canvas, so it is drawn again. */
  width: number;
  height: number;
  /** JPEG quality, 1 to 100. Default 92. */
  quality?: number;
}

/**
 * Draws the painting again at another size and encodes it, for export. Nothing about the run is
 * written into the file. With the painting's own size, no options and PNG, the pixels are those of
 * renderPainting. SVG turns text into outlines; what the canvas draws pixel by pixel (noise, soft
 * edges, letters filled with paint) becomes an embedded image or is lost.
 */
export function renderImage(p: Painting, opts: ImageOptions): Buffer {
  if (opts.format === "jpeg" && (opts.background === false || (opts.omit?.length ?? 0) > 0)) {
    throw new Error("JPEG cannot be transparent");
  }
  if (p.layers.some((l) => l.ops.some((o) => o.op === "text"))) registerFonts();
  const sized: Painting = { ...p, canvas: { ...p.canvas, width: opts.width, height: opts.height } };
  const { format, width, height, quality, ...rest } = opts;
  const options = { ...rest, ownCanvas: p.canvas };
  if (format === "svg") {
    const svg = createCanvas(width, height, SvgExportFlag.ConvertTextToPaths);
    render(svg.getContext("2d") as unknown as Ctx2D, sized, options);
    return svg.getContent();
  }
  const canvas = createCanvas(width, height);
  render(canvas.getContext("2d") as unknown as Ctx2D, sized, options);
  return format === "jpeg"
    ? canvas.toBuffer("image/jpeg", quality ?? 92)
    : canvas.toBuffer("image/png");
}

/** An encoded image (PNG, JPEG or SVG) made smaller, so that its long side is at most `longSide`. */
export async function shrinkImage(
  data: Buffer,
  longSide: number,
  format: "png" | "webp" = "png",
): Promise<Buffer> {
  if (!(Number.isInteger(longSide) && longSide > 0))
    throw new Error("longSide must be a whole number above 0");
  const image = await loadImage(data);
  const k = Math.min(1, longSide / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * k));
  const height = Math.max(1, Math.round(image.height * k));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, width, height);
  return format === "webp" ? canvas.toBuffer("image/webp", 88) : canvas.toBuffer("image/png");
}
