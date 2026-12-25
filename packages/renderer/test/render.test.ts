import { readFileSync } from "node:fs";
import {
  type Layer,
  type Painting,
  type PolygonRegion,
  parsePainting,
  type ScatterOp,
  type StrokeOp,
} from "@gaka/dsl";
import { describe, expect, it } from "vitest";
import { renderPainting } from "../src/node.ts";
import { insideSpans, keepMap } from "../src/render.ts";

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
  const square: ScatterOp["shape"] = [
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

describe("soft edges and scattered shapes", () => {
  const SIZE = 200;
  const picture = (
    op: Layer["ops"][number],
    regions: NonNullable<Painting["regions"]>,
  ): Painting => ({
    version: "0.1",
    canvas: { width: SIZE, height: SIZE, seed: 5 },
    regions,
    layers: [{ id: "a", ops: [op] }],
  });
  const box = { box: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 } };
  /** Share of painted pixels in a rectangle given in pixels. */
  const inked = (p: Painting, x: number, y: number, w: number, h: number) => {
    const { rgba } = renderPainting(p);
    let n = 0;
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) if ((rgba[(j * SIZE + i) * 4] ?? 255) < 128) n++;
    return n / (w * h);
  };
  const stroke = (feather?: number): StrokeOp => ({
    op: "stroke",
    region: "box",
    length: "short",
    width: "fine",
    density: "medium",
    palette: ["#000000"],
    opacity: 1,
    ...(feather === undefined ? {} : { feather }),
  });
  const square: ScatterOp["shape"] = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
  const scatter = (count: number): ScatterOp => ({
    op: "scatter",
    region: "box",
    shape: square,
    size: 0.02,
    count,
    palette: ["#000000"],
  });

  it("thins strokes near the outline and leaves the middle alone", () => {
    const hard = picture(stroke(), box);
    const soft = picture(stroke(0.15), box);
    expect(inked(soft, 40, 40, 120, 8)).toBeLessThan(inked(hard, 40, 40, 120, 8) / 2);
    const middle = [80, 80, 40, 40] as const;
    expect(inked(soft, ...middle)).toBeGreaterThan(inked(hard, ...middle) * 0.7);
  });

  it.each([
    { op: "fill", region: "box", color: "#000000", feather: 0.2 },
    { op: "glaze", region: "box", color: "#000000", opacity: 1, feather: 0.2 },
  ] as const)("fades a $op out towards the outline", (op) => {
    const { rgba } = renderPainting(picture(op, box));
    const red = (x: number) => rgba[(100 * SIZE + x) * 4] ?? -1;
    expect(red(38)).toBe(255); // outside
    expect(red(42)).toBeGreaterThan(230); // just inside the outline
    expect(red(60)).toBeGreaterThan(100); // halfway through the fade
    expect(red(60)).toBeLessThan(155);
    expect(red(100)).toBe(0); // middle
  });

  it("keeps the opacity and the polygon of a feathered fill", () => {
    const tri = {
      box: {
        points: [
          { x: 0, y: 1 },
          { x: 0.5, y: 0 },
          { x: 1, y: 1 },
        ] as PolygonRegion["points"],
      },
    };
    const op = {
      op: "fill",
      region: "box",
      color: "#000000",
      opacity: 0.5,
      feather: 0.05,
    } as const;
    const { rgba } = renderPainting(picture(op, tri));
    expect(rgba[(20 * SIZE + 20) * 4]).toBe(255);
    // The base lies along the canvas edge, so it does not fade.
    for (const y of [150, 199])
      expect(Math.abs((rgba[(y * SIZE + 100) * 4] ?? 0) - 128)).toBeLessThan(3);
  });

  it("treats a feather of 0 as no feather", () => {
    expect(renderPainting(picture(stroke(0), box)).pixelHash).toBe(
      renderPainting(picture(stroke(), box)).pixelHash,
    );
  });

  it("measures from the outline, but not from sides along the canvas edge", () => {
    const canvas = { width: 100, height: 100, seed: 0 };
    const keep = keepMap({ rect: { x: 0, y: 0, w: 100, h: 50 } }, 10, canvas);
    expect(keep[20 * 100 + 1]).toBe(1); // the left side is the canvas edge
    expect(keep[45 * 100 + 50]).toBeCloseTo(0.45); // the pixel's centre is 4.5 from the outline
  });

  it("measures the distance to the nearest of many sides", () => {
    const canvas = { width: 200, height: 200, seed: 0 };
    const polygon = Array.from({ length: 90 }, (_, i) => {
      const r = i % 2 === 0 ? 90 : 60;
      const turn = (i / 90) * 2 * Math.PI;
      return { x: 100 + r * Math.cos(turn), y: 100 + r * Math.sin(turn) };
    });
    const rect = { x: 10, y: 10, w: 180, h: 180 };
    const keep = keepMap({ rect, polygon }, 20, canvas);
    const toSides = (x: number, y: number) =>
      Math.min(
        ...polygon.map((a, i) => {
          const b = polygon[(i + 1) % polygon.length] ?? a;
          const [dx, dy] = [b.x - a.x, b.y - a.y];
          const t = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy);
          const c = Math.min(1, Math.max(0, t));
          return Math.hypot(x - a.x - c * dx, y - a.y - c * dy);
        }),
      );
    let checked = 0;
    keep.forEach((k, i) => {
      if (k === 0) return;
      const d = toSides(rect.x + (i % rect.w) + 0.5, rect.y + Math.floor(i / rect.w) + 0.5);
      if (Math.abs(k - Math.min(1, d / 20)) > 1e-5) throw new Error(`pixel ${i}: ${k}, ${d}`);
      checked++;
    });
    expect(checked).toBeGreaterThan(10_000);
  });

  it("paints the middle of a region narrower than its feather in full", () => {
    const strip = { box: { x: 0.45, y: 0, w: 0.1, h: 1 } };
    const op = { op: "fill", region: "box", color: "#000000", feather: 0.2 } as const;
    const { rgba } = renderPainting(picture(op, strip));
    const red = (x: number) => rgba[(100 * SIZE + x) * 4] ?? -1;
    expect(red(100)).toBe(0);
    expect(red(90)).toBeGreaterThan(230); // it still fades
  });

  it("lets strokes cross a polygon's outline by no more than the feather", () => {
    const left = {
      box: {
        points: [
          { x: 0, y: 0 },
          { x: 0.6, y: 0 },
          { x: 0.6, y: 1 },
          { x: 0, y: 1 },
        ] as PolygonRegion["points"],
      },
    };
    const long = { ...stroke(0.05), length: "long", width: "broad", density: "high" } as const;
    const { rgba } = renderPainting(picture(long, left));
    const darkest = (x: number) =>
      Math.min(...Array.from({ length: SIZE }, (_, y) => rgba[(y * SIZE + x) * 4] ?? 0));
    expect(darkest(122)).toBeLessThan(128); // over the outline at 120
    expect(darkest(127)).toBeGreaterThan(darkest(122)); // fading
    for (let x = 130; x < SIZE; x++) expect(darkest(x)).toBe(255);
  });

  it.each([0, 0.1])("draws every shape in a thin diagonal polygon (feather %d)", (feather) => {
    const strip = {
      box: {
        points: [
          { x: 0, y: 0 },
          { x: 0.01, y: 0 },
          { x: 1, y: 0.99 },
          { x: 1, y: 1 },
          { x: 0.99, y: 1 },
          { x: 0, y: 0.01 },
        ] as PolygonRegion["points"],
      },
    };
    // Faint enough that overlapping shapes add up instead of hiding each other.
    const op = { ...scatter(100), sizeJitter: 0, angleJitter: 0, opacity: 0.02, feather };
    const { rgba } = renderPainting(picture(op, strip));
    let ink = 0;
    for (let i = 0; i < rgba.length; i += 4) ink += 255 - (rgba[i] ?? 255);
    const shapes = ink / (16 * 255 * 0.02);
    expect(shapes).toBeGreaterThan(85); // a few are cut by the canvas edge
    expect(shapes).toBeLessThan(115);
  });

  it("draws the number of shapes asked for, around the region", () => {
    const one = picture({ ...scatter(1), sizeJitter: 0, angleJitter: 0 }, box);
    expect(inked(one, 0, 0, SIZE, SIZE) * SIZE * SIZE).toBeCloseTo(16, -1); // 4 x 4 pixels
    const many = picture(scatter(300), box);
    expect(inked(many, 40, 40, 120, 120)).toBeGreaterThan(0.2);
    expect(inked(many, 0, 0, SIZE, 30)).toBe(0);
  });

  it("scatters inside a polygon, deterministically", () => {
    const tri = {
      box: {
        points: [
          { x: 0, y: 1 },
          { x: 0.5, y: 0 },
          { x: 1, y: 1 },
        ] as PolygonRegion["points"],
      },
    };
    const p = picture(scatter(300), tri);
    expect(inked(p, 0, 0, 60, 60)).toBe(0);
    expect(inked(p, 60, 120, 80, 80)).toBeGreaterThan(0.05);
    expect(renderPainting(p).pixelHash).toBe(renderPainting(p).pixelHash);
  });
});
