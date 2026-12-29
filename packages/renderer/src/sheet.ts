// One image with several paintings side by side (Node only), for places that can show just an
// image, such as the README.
import { createCanvas, loadImage } from "@napi-rs/canvas";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Places pictures in rows, in order. No picture is cropped: every row is as wide as the sheet, and
 * its height, near `rowHeight`, follows from the shapes in it. Rows of too few pictures would get
 * very tall, so they stop at 1.5 times `rowHeight` and stay narrower.
 */
export function sheetLayout(
  sizes: { width: number; height: number }[],
  opts: { width: number; rowHeight: number; gap: number },
): { width: number; height: number; boxes: Box[] } {
  const { width, rowHeight, gap } = opts;
  const ratios = sizes.map((s) => s.width / s.height);
  const total = ratios.reduce((sum, r) => sum + r, 0);
  const count = Math.max(1, Math.round((total * rowHeight) / width));
  const rows: number[][] = Array.from({ length: count }, () => []);
  let before = 0;
  for (const r of ratios) {
    // The row that the middle of this picture falls in, if all of them stood in one long line.
    rows[Math.min(count - 1, Math.floor(((before + r / 2) / total) * count))]?.push(r);
    before += r;
  }
  const boxes: Box[] = [];
  let y = 0;
  for (const row of rows.filter((r) => r.length > 0)) {
    const free = width - gap * (row.length - 1);
    const height = Math.min(free / row.reduce((sum, r) => sum + r, 0), rowHeight * 1.5);
    let x = 0;
    for (const r of row) {
      // Whole pixels, so that the edges stay sharp.
      const left = Math.round(x);
      const top = Math.round(y);
      boxes.push({
        x: left,
        y: top,
        width: Math.round(x + r * height) - left,
        height: Math.round(y + height) - top,
      });
      x += r * height + gap;
    }
    y += height + gap;
  }
  return { width, height: Math.max(1, Math.round(y - gap)), boxes };
}

/** Encoded images on one sheet, as WebP. The gaps are transparent, so it suits a light or dark page. */
export async function contactSheet(
  images: Buffer[],
  opts: { width: number; rowHeight: number; gap: number },
): Promise<Buffer> {
  if (images.length === 0) throw new Error("a sheet needs at least one image");
  const loaded = await Promise.all(images.map((data) => loadImage(data)));
  const { width, height, boxes } = sheetLayout(loaded, opts);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  for (const [i, image] of loaded.entries()) {
    const box = boxes[i];
    if (box !== undefined) ctx.drawImage(image, box.x, box.y, box.width, box.height);
  }
  return canvas.toBuffer("image/webp", 88);
}
