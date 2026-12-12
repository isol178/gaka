import { readFileSync } from "node:fs";
import { type Layer, type Painting, type PolygonRegion, parsePainting } from "@gaka/dsl";
import { describe, expect, it } from "vitest";
import { renderPainting } from "../src/node.ts";
import { insideSpans } from "../src/render.ts";

function load(): Painting {
  const text = readFileSync(
    new URL("../../dsl/test/fixtures/valid/mountain-morning.json", import.meta.url),
    "utf8",
  );
  const r = parsePainting(text);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.painting;
}

describe("renderPainting", () => {
  it("is deterministic for the same DSL and seed", () => {
    const p = load();
    expect(renderPainting(p).pixelHash).toBe(renderPainting(p).pixelHash);
  });

  it("changes output when the seed changes", () => {
    const p = load();
    const q = { ...p, canvas: { ...p.canvas, seed: p.canvas.seed + 1 } };
    expect(renderPainting(p).pixelHash).not.toBe(renderPainting(q).pixelHash);
  });

  it("isolates RNG streams per layer (prepending a layer does not move later strokes)", () => {
    const p = load();
    // An invisible stroke layer consumes randomness. With one shared RNG this would shift every
    // later stroke; with per-(layer, op) derived streams the image must be pixel-identical.
    const invisible: Layer = {
      id: "probe",
      ops: [{ op: "stroke", palette: ["#000000"], density: "high", opacity: 0 }],
    };
    const withProbe: Painting = { ...p, layers: [invisible, ...p.layers] };
    expect(renderPainting(withProbe).pixelHash).toBe(renderPainting(p).pixelHash);
  });

  it("emits a PNG of the declared size", () => {
    const p = load();
    const { png, rgba } = renderPainting(p);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(rgba.length).toBe(p.canvas.width * p.canvas.height * 4);
  });
});

describe("polygon regions", () => {
  // A triangle whose apex is at the top centre and whose base spans the bottom edge.
  const triangle: PolygonRegion = {
    points: [
      { x: 0, y: 1 },
      { x: 0.5, y: 0 },
      { x: 1, y: 1 },
    ],
  };
  const base = (ops: Layer["ops"]): Painting => ({
    version: "0.1",
    canvas: { width: 64, height: 64, seed: 3 },
    regions: { tri: triangle },
    layers: [{ id: "a", ops }],
  });
  const pixel = (rgba: Uint8ClampedArray, x: number, y: number) =>
    Array.from(rgba.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 3));

  it("clips fill to the polygon", () => {
    const { rgba } = renderPainting(base([{ op: "fill", region: "tri", color: "#000000" }]));
    expect(pixel(rgba, 32, 60)).toEqual([0, 0, 0]); // inside, near the base
    expect(pixel(rgba, 2, 4)).toEqual([255, 255, 255]); // top-left corner, outside
    expect(pixel(rgba, 61, 4)).toEqual([255, 255, 255]); // top-right corner, outside
  });

  it("clips strokes to the polygon", () => {
    const { rgba } = renderPainting(
      base([{ op: "stroke", region: "tri", palette: ["#000000"], density: "high", opacity: 1 }]),
    );
    for (const [x, y] of [
      [1, 1],
      [62, 1],
      [4, 20],
      [59, 20],
    ] as const) {
      expect(pixel(rgba, x, y)).toEqual([255, 255, 255]);
    }
  });

  it("masks noise to the polygon even though putImageData ignores the clip", () => {
    const grey = base([
      { op: "fill", color: "#808080" },
      { op: "noise", region: "tri", strength: 0.5 },
    ]);
    const { rgba } = renderPainting(grey);
    expect(pixel(rgba, 2, 4)).toEqual([128, 128, 128]);
    expect(pixel(rgba, 61, 4)).toEqual([128, 128, 128]);
    const insideChanged = [10, 20, 30, 40, 50].some(
      (x) => pixel(rgba, x, 60).join() !== "128,128,128",
    );
    expect(insideChanged).toBe(true);
  });

  it("is deterministic", () => {
    const p = base([
      { op: "fill", region: "tri", color: "#336699" },
      { op: "noise", region: "tri", strength: 0.1 },
    ]);
    expect(renderPainting(p).pixelHash).toBe(renderPainting(p).pixelHash);
  });
});

describe("insideSpans", () => {
  const square = [
    { x: 2, y: 2 },
    { x: 6, y: 2 },
    { x: 6, y: 6 },
    { x: 2, y: 6 },
  ];

  it("returns the pixels whose centres are inside", () => {
    expect(insideSpans(square, 3)).toEqual([[2, 6]]);
    expect(insideSpans(square, 1)).toEqual([]);
    expect(insideSpans(square, 6)).toEqual([]);
  });
});
