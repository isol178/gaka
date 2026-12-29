import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Painting } from "@gaka/dsl";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { renderImage, renderPainting } from "../src/node.ts";

const FIXTURES = join(import.meta.dirname, "../../dsl/test/fixtures/valid");
const fixture = (name: string): Painting =>
  JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as Painting;

/** The RGBA pixels of an encoded image. */
async function pixels(data: Buffer, width: number, height: number): Promise<Uint8ClampedArray> {
  const image = await loadImage(data);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, width, height).data;
}

describe("renderImage", () => {
  const lake = fixture("lake-ridge");
  const { width, height } = lake.canvas;

  it("gives the very pixels of renderPainting at the painting's own size", () => {
    const png = renderImage(lake, { format: "png", width, height });
    expect(png.equals(renderPainting(lake).png)).toBe(true);
  });

  it("draws the painting again at a larger size", () => {
    const png = renderImage(lake, { format: "png", width: width * 2, height: height * 2 });
    expect(png.readUInt32BE(16)).toBe(width * 2);
    expect(png.readUInt32BE(20)).toBe(height * 2);
  });

  it("encodes JPEG at the quality asked for, and never with a transparent background", () => {
    const low = renderImage(lake, { format: "jpeg", width, height, quality: 30 });
    const high = renderImage(lake, { format: "jpeg", width, height, quality: 95 });
    expect([low[0], low[1]]).toEqual([0xff, 0xd8]);
    expect(low.length).toBeLessThan(high.length);
    expect(() => renderImage(lake, { format: "jpeg", width, height, background: false })).toThrow(
      /transparent/,
    );
  });

  it("leaves a layer out without moving the strokes of the others", async () => {
    const [bottom, ...rest] = lake.layers;
    if (bottom === undefined) throw new Error("expected layers");
    const omitted = renderImage(lake, { format: "png", width, height, omit: [bottom.id] });
    const without = renderPainting({ ...lake, layers: rest as Painting["layers"] }).png;
    expect(omitted.equals(without)).toBe(true);

    const clear = renderImage(lake, {
      format: "png",
      width,
      height,
      background: false,
      omit: [bottom.id],
    });
    const rgba = await pixels(clear, width, height);
    let transparent = 0;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] === 0) transparent++;
    expect(transparent).toBeGreaterThan(0);
  });

  it("turns text into outlines in SVG", () => {
    const poster = fixture("book-fair-poster");
    const { width: w, height: h } = poster.canvas;
    const svg = renderImage(poster, { format: "svg", width: w, height: h }).toString("utf8");
    expect(svg).toContain("<svg");
    expect(svg).not.toContain("<text");
  });
});
