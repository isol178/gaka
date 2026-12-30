import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { contactSheet, sheetLayout, shrinkImage } from "../src/node.ts";

const OPTS = { width: 1600, rowHeight: 500, gap: 16 };
const LANDSCAPE = { width: 1024, height: 768 };
const SQUARE = { width: 1024, height: 1024 };
const PORTRAIT = { width: 768, height: 1024 };

/** An image of one color, as PNG. */
function plain({ width, height }: { width: number; height: number }, color: string): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return canvas.toBuffer("image/png");
}

describe("sheetLayout", () => {
  it("fills every row to the full width without changing a picture's shape", () => {
    const sizes = [PORTRAIT, LANDSCAPE, LANDSCAPE, SQUARE, PORTRAIT, SQUARE];
    const { width, height, boxes } = sheetLayout(sizes, OPTS);
    expect(width).toBe(1600);
    expect(boxes).toHaveLength(sizes.length);
    const rows = [...new Set(boxes.map((b) => b.y))].map((y) => boxes.filter((b) => b.y === y));
    expect(rows.map((r) => r.length)).toEqual([3, 3]);
    for (const row of rows) {
      const last = row.at(-1);
      expect((last?.x ?? 0) + (last?.width ?? 0)).toBe(1600);
    }
    for (const [i, box] of boxes.entries()) {
      const size = sizes[i] ?? SQUARE;
      expect(Math.abs(box.width - (box.height * size.width) / size.height)).toBeLessThanOrEqual(2);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
    }
  });

  it("does not blow up a single picture to the full width", () => {
    const { height, boxes } = sheetLayout([PORTRAIT], OPTS);
    expect(height).toBe(750);
    expect(boxes[0]).toEqual({ x: 0, y: 0, width: 563, height: 750 });
  });
});

describe("contactSheet", () => {
  it("draws the images in order, with see-through gaps, as WebP", async () => {
    const sheet = await contactSheet([plain(SQUARE, "#ff0000"), plain(SQUARE, "#0000ff")], {
      width: 210,
      rowHeight: 100,
      gap: 10,
    });
    expect(sheet.toString("latin1", 8, 12)).toBe("WEBP");
    const image = await loadImage(sheet);
    expect([image.width, image.height]).toEqual([210, 100]);
    const ctx = createCanvas(210, 100).getContext("2d");
    ctx.drawImage(image, 0, 0);
    const at = (x: number) => ctx.getImageData(x, 50, 1, 1).data;
    expect(at(50)[0]).toBeGreaterThan(200);
    expect(at(160)[2]).toBeGreaterThan(200);
    expect(at(105)[3]).toBe(0);
  });

  it("needs at least one image", async () => {
    await expect(contactSheet([], OPTS)).rejects.toThrow(/at least one/);
  });
});

describe("shrinkImage", () => {
  it("can encode WebP, and never enlarges", async () => {
    const small = await shrinkImage(plain(LANDSCAPE, "#336699"), 512, "webp");
    expect(small.toString("latin1", 8, 12)).toBe("WEBP");
    const image = await loadImage(small);
    expect([image.width, image.height]).toEqual([512, 384]);
    const same = await loadImage(await shrinkImage(plain(LANDSCAPE, "#336699"), 4096, "webp"));
    expect([same.width, same.height]).toEqual([1024, 768]);
  });
});
