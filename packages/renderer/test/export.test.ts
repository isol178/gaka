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

describe("renderImage of letters filled with paint", () => {
  const poster = (noise: boolean): Painting =>
    ({
      version: "0.1",
      canvas: { width: 192, height: 256, seed: 7 },
      regions: { frame: { x: 0.05, y: 0.2, w: 0.9, h: 0.6 } },
      layers: [
        {
          id: "title",
          ops: [
            {
              op: "text",
              text: "GA",
              font: "heavy",
              size: 0.5,
              color: "#000000",
              region: "frame",
              paint: [
                { op: "fill", color: "#808080" },
                ...(noise ? [{ op: "noise", strength: 0.2 }] : []),
                {
                  op: "stroke",
                  dir: "random",
                  length: "long",
                  density: "high",
                  palette: ["#ff0000", "#0000ff"],
                  opacity: 1,
                },
              ],
            },
          ],
        },
      ],
    }) as Painting;

  /** The mean difference of red, inside the letters, between the painting and one drawn twice as large. */
  async function redGap(p: Painting): Promise<number> {
    const { width, height } = p.canvas;
    const own = await pixels(renderImage(p, { format: "png", width, height }), width, height);
    const large = await loadImage(
      renderImage(p, { format: "png", width: width * 2, height: height * 2 }),
    );
    const shrunk = createCanvas(width, height);
    shrunk.getContext("2d").drawImage(large, 0, 0, width, height);
    const back = shrunk.getContext("2d").getImageData(0, 0, width, height).data;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < own.length; i += 4) {
      if ((own[i] ?? 0) === 255 && (own[i + 1] ?? 0) === 255) continue;
      sum += Math.abs((own[i] ?? 0) - (back[i] ?? 0));
      n++;
    }
    return sum / n;
  }

  it("keeps the strokes after noise where they are when drawn larger", async () => {
    // The strokes differ a little at another size anyway; noise before them must not add to it.
    // With one stream for every op inside, the gap with noise was about 2.5 times the other.
    const plain = await redGap(poster(false));
    expect(await redGap(poster(true))).toBeLessThan(plain * 1.2);
  });

  it("draws the same pixels as before at the painting's own size", () => {
    const p = poster(true);
    const { width, height } = p.canvas;
    expect(renderImage(p, { format: "png", width, height }).equals(renderPainting(p).png)).toBe(
      true,
    );
  });
});
