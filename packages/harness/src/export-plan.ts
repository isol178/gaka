// What an export will be, worked out without drawing it (docs/plans/web-ui.md, P7): its size, its
// file name and what an SVG cannot keep. No runtime imports, so the local pages can use it too.
import type { Op, Painting } from "@gaka/dsl";

export type ImageFormat = "png" | "jpeg" | "svg";

/** The longest side an export may have, for now: what was measured for time and memory (D24). */
export const MAX_LONG_SIDE = 4096;

export const SCALES = [1, 2, 4] as const;

export const FORMATS: readonly ImageFormat[] = ["png", "jpeg", "svg"];

/** What shows the painting being made (docs/plans/web-ui-refresh.md, P8). */
export type VideoFormat = "mp4" | "gif";

export const VIDEO_FORMATS: readonly VideoFormat[] = ["mp4", "gif"];

export const isVideo = (format: string): format is VideoFormat =>
  (VIDEO_FORMATS as readonly string[]).includes(format);

/** The long side of a video unless another is asked for. */
export const VIDEO_LONG_SIDE = 640;

export interface ExportRequest {
  format: ImageFormat;
  /** Either a scale, or the width or the height in pixels; the other side keeps the aspect ratio. */
  scale?: number;
  width?: number;
  height?: number;
  /** JPEG quality, 1 to 100. */
  quality?: number;
  /** Leave out the white ground (D25). PNG and SVG only. */
  transparent?: boolean;
  /** Layers left out, for a transparent background; a person picks them (D25). */
  omit?: string[];
}

/** A request that cannot be met, with a message for the person. */
export class ExportError extends Error {
  override name = "ExportError";
}

/** The width and height an export will have, or an ExportError saying why it cannot. */
export function exportSize(
  canvas: { width: number; height: number },
  req: Pick<ExportRequest, "scale" | "width" | "height">,
): { width: number; height: number } {
  const given = [req.scale, req.width, req.height].filter((v) => v !== undefined).length;
  if (given > 1) {
    throw new ExportError(
      "倍率、幅、高さのどれか1つだけを指定してください。縦横比を変えると構図が崩れます",
    );
  }
  const whole = (v: number | undefined) => v === undefined || (Number.isInteger(v) && v > 0);
  if (!whole(req.width) || !whole(req.height)) {
    throw new ExportError("幅と高さは 1 以上の整数で指定してください");
  }
  if (req.scale !== undefined && !(SCALES as readonly number[]).includes(req.scale)) {
    throw new ExportError(`倍率は ${SCALES.join("、")} のどれかです`);
  }
  const ratio = canvas.height / canvas.width;
  const size =
    req.width !== undefined
      ? { width: req.width, height: Math.max(1, Math.round(req.width * ratio)) }
      : req.height !== undefined
        ? { width: Math.max(1, Math.round(req.height / ratio)), height: req.height }
        : { width: canvas.width * (req.scale ?? 1), height: canvas.height * (req.scale ?? 1) };
  if (Math.max(size.width, size.height) > MAX_LONG_SIDE) {
    throw new ExportError(
      `長い辺が ${MAX_LONG_SIDE}px を超えます（${size.width}×${size.height}）。小さくしてください`,
    );
  }
  return size;
}

/**
 * The size of a video of the painting. It is never larger than the painting, and both sides are
 * even, which H.264 needs, so the aspect ratio can be off by a pixel.
 */
export function videoSize(
  canvas: { width: number; height: number },
  longSide = VIDEO_LONG_SIDE,
): { width: number; height: number } {
  if (!(Number.isInteger(longSide) && longSide >= 16)) {
    throw new ExportError("動画の長い辺は 16 以上の整数で指定してください");
  }
  const k = Math.min(1, longSide / Math.max(canvas.width, canvas.height));
  const even = (v: number) => Math.max(2, 2 * Math.round((v * k) / 2));
  return { width: even(canvas.width), height: even(canvas.height) };
}

/** Every op of the layers kept, with the ops painted inside letters. */
function opsOf(p: Painting, omit: readonly string[]): Op[] {
  return p.layers
    .filter((l) => !omit.includes(l.id))
    .flatMap((l) => l.ops.flatMap((o): Op[] => (o.op === "text" ? [o, ...(o.paint ?? [])] : [o])));
}

/**
 * What an SVG of the painting will not keep as it is (D20): the canvas draws these pixel by pixel,
 * so they are lost or become embedded images. Empty when the SVG keeps everything.
 */
export function svgLosses(p: Painting, omit: readonly string[] = []): string[] {
  const ops = opsOf(p, omit);
  const losses: string[] = [];
  if (ops.some((o) => o.op === "noise")) losses.push("粒子（noise）は入りません");
  if (ops.some((o) => o.op !== "scatter" && "feather" in o && o.feather)) {
    losses.push("輪郭をぼかした部分は画像として埋め込まれます");
  }
  if (ops.some((o) => o.op === "text" && (o.paint?.length ?? 0) > 0)) {
    losses.push("中を塗った文字は画像として埋め込まれます");
  }
  if (ops.some((o) => o.op === "script" && (o.opacity ?? 1) < 1)) {
    losses.push("半透明の線（script）は画像として埋め込まれます");
  }
  // The SVG keeps no compositing: the paint covers what is under it, so the colors change a lot.
  const blends = [
    ...new Set(
      ops.flatMap((o) =>
        "blend" in o && o.blend !== undefined && o.blend !== "normal" ? [o.blend] : [],
      ),
    ),
  ];
  if (blends.length > 0) {
    losses.push(
      `合成（${blends.join("、")}）は入らず、重ねた色が下の絵を覆うので、色が大きく変わります`,
    );
  }
  return losses;
}

const EXTENSION: Record<ImageFormat | VideoFormat, string> = {
  png: "png",
  jpeg: "jpg",
  svg: "svg",
  mp4: "mp4",
  gif: "gif",
};

export const MIME: Record<ImageFormat | VideoFormat, string> = {
  mp4: "video/mp4",
  gif: "image/gif",
  png: "image/png",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
};

/** What an export left out or chose, which its file name says so two exports do not clash. */
export interface ExportNameParts {
  transparent?: boolean;
  omit?: readonly string[];
  quality?: number;
  /** A video of every version up to this one. */
  whole?: boolean;
}

/**
 * The file name of an export: the run, the version, the size, and the settings that change the
 * picture, e.g. <run>-v2-1536x2048-transparent-without-sky.png or <run>-v2-1536x2048-q80.jpg.
 */
export function exportFileName(
  run: string,
  version: number,
  size: { width: number; height: number },
  format: ImageFormat | VideoFormat,
  parts: ExportNameParts = {},
): string {
  const safe = (id: string) => id.replace(/[^A-Za-z0-9_-]+/g, "_");
  const omit = [...(parts.omit ?? [])].sort().map(safe);
  const clear = parts.transparent ? "-transparent" : "";
  const without = omit.length > 0 ? `-without-${omit.join("+")}` : "";
  const quality = format === "jpeg" && parts.quality !== undefined ? `-q${parts.quality}` : "";
  const whole = parts.whole ? "-whole" : "";
  return `${run}-v${version}${whole}-${size.width}x${size.height}${clear}${without}${quality}.${EXTENSION[format]}`;
}
