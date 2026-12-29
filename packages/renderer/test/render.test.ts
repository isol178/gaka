import { readFileSync } from "node:fs";
import {
  type EllipseRegion,
  type Gradient,
  type Layer,
  type Painting,
  type PolygonRegion,
  parsePainting,
  type ScatterOp,
  type ScriptOp,
  type StrokeOp,
  type TextOp,
} from "@gaka/dsl";
import { describe, expect, it } from "vitest";
import { renderPainting } from "../src/node.ts";
import { insideSpans, keepMap, outlineDirection, smoothed } from "../src/render.ts";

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

describe("smooth regions", () => {
  const canvas = { width: 200, height: 200, seed: 1 };
  const box = (pts: { x: number; y: number }[]) => ({
    left: Math.min(...pts.map((p) => p.x)),
    right: Math.max(...pts.map((p) => p.x)),
    top: Math.min(...pts.map((p) => p.y)),
    bottom: Math.max(...pts.map((p) => p.y)),
  });

  it("paints the same picture as before when smooth is 0", () => {
    const tri: PolygonRegion = {
      points: [
        { x: 0.1, y: 0.9 },
        { x: 0.5, y: 0.1 },
        { x: 0.9, y: 0.9 },
      ],
    };
    const hash = (smooth?: number) =>
      renderPainting({
        version: "0.1",
        canvas,
        regions: { tri: smooth === undefined ? tri : { ...tri, smooth } },
        layers: [{ id: "a", ops: [{ op: "fill", region: "tri", color: "#000000" }] }],
      }).pixelHash;
    expect(hash(0)).toBe(hash());
    expect(hash(1)).not.toBe(hash());
  });

  it("turns an octagon into nearly a circle that passes through its points", () => {
    const octagon = Array.from({ length: 8 }, (_, i) => ({
      x: 100 + 60 * Math.cos((i * Math.PI) / 4),
      y: 100 + 60 * Math.sin((i * Math.PI) / 4),
    }));
    const curve = smoothed(octagon, 1, canvas);
    for (const pt of octagon) expect(curve).toContainEqual(pt);
    // The straight sides of the octagon come as near as 55.4 to the centre.
    for (const { x, y } of curve) {
      const r = Math.hypot(x - 100, y - 100);
      expect(r).toBeGreaterThan(58.5);
      expect(r).toBeLessThan(60.5);
    }
  });

  it("keeps sides along the canvas edge, and the corners at their ends, straight", () => {
    const sea = [
      { x: 0, y: 120 },
      { x: 200, y: 120 },
      { x: 200, y: 200 },
      { x: 0, y: 200 },
    ];
    expect(smoothed(sea, 1, canvas)).toEqual(sea);
  });

  it("does not swell a thin bar or a pointed tip", () => {
    const bar = [
      { x: 20, y: 95 },
      { x: 180, y: 95 },
      { x: 180, y: 105 },
      { x: 20, y: 105 },
    ];
    const b = box(smoothed(bar, 1, canvas));
    expect(b.top).toBeGreaterThan(92);
    expect(b.bottom).toBeLessThan(108);
    expect(b.right).toBeLessThan(184);
    const spike = [
      { x: 95, y: 180 },
      { x: 100, y: 20 },
      { x: 105, y: 180 },
    ];
    const near = smoothed(spike, 1, canvas).filter((pt) => pt.y < 100);
    expect(box(near).right - box(near).left).toBeLessThan(10);
  });
});

describe("ellipse regions", () => {
  const W = 120;
  const H = 80;
  const paint = (region: EllipseRegion, ops: Layer["ops"]) => {
    const { rgba } = renderPainting({
      version: "0.1",
      canvas: { width: W, height: H, seed: 1 },
      regions: { r: region },
      layers: [{ id: "a", ops }],
    });
    return (x: number, y: number) => rgba[(y * W + x) * 4] ?? 255;
  };
  const black: Layer["ops"] = [{ op: "fill", region: "r", color: "#000000" }];

  it("is a circle for equal radii on a canvas that is not square", () => {
    // Radius 20 around (60, 40).
    const at = paint({ cx: 0.5, cy: 0.5, rx: 0.25, ry: 0.25 }, black);
    for (const [x, y] of [
      [42, 40],
      [77, 40],
      [60, 22],
      [60, 57],
      [47, 27],
    ] as const)
      expect(at(x, y)).toBe(0);
    for (const [x, y] of [
      [38, 40],
      [81, 40],
      [60, 18],
      [60, 61],
      [44, 24],
    ] as const)
      expect(at(x, y)).toBe(255);
  });

  it("turns clockwise and is cut at the canvas edge", () => {
    const at = paint({ cx: 0.5, cy: 0.5, rx: 0.45, ry: 0.05, angle: 45 }, black);
    expect(at(80, 60)).toBe(0);
    expect(at(80, 20)).toBe(255);
    const corner = paint({ cx: 0, cy: 0, rx: 0.5, ry: 0.5 }, black);
    expect(corner(0, 0)).toBe(0);
    expect(corner(40, 40)).toBe(255);
  });

  it.each(["noise", "scatter", "stroke", "glaze"] as const)("keeps %s inside", (op) => {
    const ops: Layer["ops"] = {
      noise: [{ op: "noise" as const, region: "r", strength: 0.5 }],
      scatter: [
        {
          op: "scatter" as const,
          region: "r",
          shape: [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 0.5, y: 1 },
          ] as [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }],
          size: 0.02,
          count: 200,
          palette: ["#000000"] as [string],
        },
      ],
      stroke: [
        {
          op: "stroke" as const,
          region: "r",
          dir: "outline" as const,
          palette: ["#000000"] as [string],
        },
      ],
      glaze: [{ op: "glaze" as const, region: "r", color: "#000000", opacity: 1, feather: 0.1 }],
    }[op];
    const at = paint({ cx: 0.5, cy: 0.5, rx: 0.25, ry: 0.25 }, ops);
    let inside = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        if (at(x, y) === 255) continue;
        inside++;
        expect(Math.hypot(x + 0.5 - 60, y + 0.5 - 40)).toBeLessThan(23);
      }
    expect(inside).toBeGreaterThan(100);
  });
});

describe("strokes along the outline", () => {
  const turnedFrom = (a: number, b: number) => Math.abs(Math.sin(a - b));

  it("run around a circle", () => {
    const ring = Array.from({ length: 60 }, (_, i) => ({
      x: 100 + 50 * Math.cos((i * Math.PI) / 30),
      y: 100 + 50 * Math.sin((i * Math.PI) / 30),
    }));
    const direction = outlineDirection(ring.map((a, i) => [a, ring[(i + 1) % 60] ?? a] as const));
    for (let i = 0; i < 24; i++) {
      const t = (i * Math.PI) / 12 + 0.05;
      for (const r of [15, 30, 45]) {
        const d = direction(100 + r * Math.cos(t), 100 + r * Math.sin(t));
        expect(turnedFrom(d, t + Math.PI / 2)).toBeLessThan(0.1);
      }
    }
  });

  it("run lengthwise in a narrow band, whichever way it lies", () => {
    for (const lie of [0, 0.7, Math.PI / 2, 2.5]) {
      const corner = (along: number, across: number) => ({
        x: 100 + along * Math.cos(lie) - across * Math.sin(lie),
        y: 100 + along * Math.sin(lie) + across * Math.cos(lie),
      });
      const band = [corner(-60, -5), corner(60, -5), corner(60, 5), corner(-60, 5)];
      const direction = outlineDirection(band.map((a, i) => [a, band[(i + 1) % 4] ?? a] as const));
      for (const along of [-40, 0, 40]) {
        const { x, y } = corner(along, 1);
        expect(turnedFrom(direction(x, y), lie)).toBeLessThan(0.05);
      }
    }
  });

  it("stay horizontal on the whole canvas, which has no outline", () => {
    const hash = (dir: "horizontal" | "outline") =>
      renderPainting({
        version: "0.1",
        canvas: { width: 64, height: 64, seed: 2 },
        layers: [{ id: "a", ops: [{ op: "stroke", dir, palette: ["#000000"] }] }],
      }).pixelHash;
    expect(hash("outline")).toBe(hash("horizontal"));
  });
});

describe("gradients", () => {
  const W = 120;
  const H = 80;
  const paint = (ops: Layer["ops"], regions: Painting["regions"] = {}) => {
    const { rgba } = renderPainting({
      version: "0.1",
      canvas: { width: W, height: H, seed: 1 },
      regions,
      layers: [{ id: "a", ops }],
    });
    return (x: number, y: number) => rgba[(y * W + x) * 4] ?? -1;
  };
  const blackToWhite: Gradient["stops"] = [
    { at: 0, color: "#000000" },
    { at: 1, color: "#ffffff" },
  ];

  it("runs in the direction of the angle, from corner to corner", () => {
    const linear = (angle?: number) =>
      paint([
        {
          op: "fill",
          gradient: {
            type: "linear",
            stops: blackToWhite,
            ...(angle !== undefined ? { angle } : {}),
          },
        },
      ]);
    const right = linear(0);
    expect(right(1, 40)).toBeLessThan(8);
    expect(right(118, 40)).toBeGreaterThan(247);
    expect(right(60, 5)).toBe(right(60, 75));
    const down = linear();
    expect(down(60, 1)).toBeLessThan(8);
    expect(down(60, 78)).toBeGreaterThan(247);
    const slanted = linear(45);
    expect(slanted(0, 0)).toBeLessThan(5);
    expect(slanted(119, 79)).toBeGreaterThan(250);
    expect(Math.abs(slanted(59, 39) - 127)).toBeLessThan(4);
  });

  it("does not depend on the order in which the stops are listed", () => {
    const [a, b] = blackToWhite;
    const at = paint([{ op: "fill", gradient: { type: "linear", angle: 0, stops: [b, a] } }]);
    expect(at(1, 40)).toBeLessThan(8);
  });

  it("is round around its center, and fits the region when given no place", () => {
    const at = paint([
      {
        op: "fill",
        gradient: { type: "radial", cx: 0.25, cy: 0.5, rx: 0.25, ry: 0.25, stops: blackToWhite },
      },
    ]);
    // Radius 20 around (30, 40).
    expect(at(30, 40)).toBeLessThan(15);
    expect(Math.abs(at(40, 40) - at(30, 50))).toBeLessThan(3);
    expect(Math.abs(at(40, 40) - 134)).toBeLessThan(10);
    expect(at(80, 40)).toBe(255);
    const fitted = paint(
      [{ op: "fill", region: "r", gradient: { type: "radial", stops: blackToWhite } }],
      { r: { x: 0.5, y: 0, w: 0.5, h: 0.5 } },
    );
    expect(fitted(90, 20)).toBeLessThan(15);
    expect(Math.abs(fitted(104, 20) - fitted(90, 29))).toBeLessThan(12);
    expect(fitted(30, 20)).toBe(255);
  });

  it("keeps the middle of an ellipse that the canvas edge cuts", () => {
    const at = paint(
      [{ op: "fill", region: "r", gradient: { type: "radial", stops: blackToWhite } }],
      {
        r: { cx: 0, cy: 0.5, rx: 0.5, ry: 0.5 },
      },
    );
    expect(at(0, 40)).toBeLessThan(10);
    expect(at(30, 40)).toBeGreaterThan(at(10, 40));
  });

  it.each([0, 0.05])("lets a see-through stop show what is below, with feather %f", (feather) => {
    const at = paint([
      { op: "fill", color: "#ff0000" },
      {
        op: "glaze",
        opacity: 1,
        ...(feather ? { feather } : {}),
        gradient: {
          type: "linear",
          angle: 0,
          stops: [
            { at: 0, color: "#000000" },
            { at: 1, color: "#000000", opacity: 0 },
          ],
        },
      },
    ]);
    expect(at(2, 40)).toBeLessThan(12);
    expect(Math.abs(at(60, 40) - 127)).toBeLessThan(6);
    expect(at(117, 40)).toBeGreaterThan(245);
  });
});

describe("blend modes", () => {
  const W = 40;
  const paint = (ops: Layer["ops"], regions: Painting["regions"] = {}) => {
    const { rgba, pixelHash } = renderPainting({
      version: "0.1",
      canvas: { width: W, height: W, seed: 1 },
      regions,
      layers: [{ id: "a", ops }],
    });
    const at = (x: number, y: number) => [...rgba.subarray((y * W + x) * 4, (y * W + x) * 4 + 3)];
    return { at, rgba, pixelHash };
  };
  const below: Layer["ops"][number] = { op: "fill", color: "#804020" };

  it.each([
    // 128 * 128 / 255, 64 * 128 / 255, 32 * 128 / 255
    ["multiply", [64, 32, 16]],
    // 255 - (255 - c) * 127 / 255
    ["screen", [192, 160, 144]],
  ] as const)("%s mixes with what is below", (blend, expected) => {
    const { at } = paint([below, { op: "fill", color: "#808080", blend }]);
    at(20, 20).forEach((v, i) => {
      expect(Math.abs(v - (expected[i] ?? 0))).toBeLessThanOrEqual(2);
    });
  });

  it("keeps opacity, and leaves what is outside the region alone", () => {
    const { at } = paint(
      [below, { op: "glaze", region: "r", color: "#000000", opacity: 0.5, blend: "multiply" }],
      { r: { x: 0, y: 0, w: 0.5, h: 1 } },
    );
    expect(Math.abs((at(5, 20)[0] ?? 0) - 64)).toBeLessThanOrEqual(2);
    expect(at(30, 20)).toEqual([128, 64, 32]);
  });

  it.each([0, 0.05])("mixes overlapping strokes in once, with feather %f", (feather) => {
    const strokes: Layer["ops"][number] = {
      op: "stroke",
      region: "r",
      palette: ["#808080"],
      width: "broad",
      density: "high",
      opacity: 1,
      blend: "multiply",
      ...(feather ? { feather } : {}),
    };
    const { rgba } = paint([{ op: "fill", color: "#ffffff" }, strokes], {
      r: {
        points: [
          { x: 0.1, y: 0.1 },
          { x: 0.9, y: 0.1 },
          { x: 0.9, y: 0.9 },
          { x: 0.1, y: 0.9 },
        ],
      },
    });
    // Multiplied twice where strokes cross, the darkest pixel would be 64.
    const darkest = rgba.reduce((m, v, i) => (i % 4 === 3 ? m : Math.min(m, v)), 255);
    expect(darkest).toBeGreaterThan(125);
    expect(darkest).toBeLessThan(131);
  });

  it("treats normal as no blend at all", () => {
    const op: Layer["ops"][number] = { op: "stroke", palette: ["#808080"] };
    expect(paint([below, { ...op, blend: "normal" }]).pixelHash).toBe(paint([below, op]).pixelHash);
  });

  it("keeps blended paint inside letters", () => {
    const text = (color: string, paintOps: NonNullable<TextOp["paint"]>) =>
      paint(
        [
          { op: "fill", color: "#ffffff" },
          {
            op: "text",
            region: "r",
            text: "I",
            font: "heavy",
            size: 0.8,
            color,
            align: "center",
            valign: "middle",
            paint: paintOps,
          },
        ],
        { r: { x: 0, y: 0, w: 1, h: 1 } },
      );
    // Not a letter set in #404040: how soft its edges are depends on the color of the text.
    const plain = text("#808080", [{ op: "fill", color: "#404040" }]).rgba;
    const mixed = text("#808080", [{ op: "fill", color: "#808080", blend: "multiply" }]).rgba;
    let inked = 0;
    plain.forEach((v, i) => {
      if (v < 255) inked++;
      // The same letter in the mixed color, edges included.
      expect(Math.abs(v - (mixed[i] ?? 0))).toBeLessThanOrEqual(2);
    });
    expect(inked).toBeGreaterThan(50);
  });
});

describe("script op", () => {
  const W = 100;
  const paint = (op: Partial<ScriptOp>) => {
    const { rgba } = renderPainting({
      version: "0.1",
      canvas: { width: W * 2, height: W, seed: 1 },
      layers: [
        // The code would fail if anything ran it.
        { id: "a", ops: [{ op: "script", code: ["throw 1;"], palette: ["#000000"], ...op }] },
      ],
    });
    return (x: number, y: number) => rgba[(y * W * 2 + x) * 4] ?? -1;
  };

  it("draws a line that tapers, measured in the canvas's shorter side", () => {
    const at = paint({ drawn: [[0, 0, 0.5, 0.4, 2, 0.5, 0]] });
    expect(at(2, 35)).toBe(0); // 20 px to each side of the middle at the start
    expect(at(2, 25)).toBe(255);
    expect(at(150, 50)).toBe(0); // 5 px to each side three quarters along
    expect(at(150, 40)).toBe(255);
  });

  it("leaves no hole or notch in a sharp bend", () => {
    const at = paint({ drawn: [[0, 0.2, 0.8, 0.2, 1, 0.3, 0.2, 0.2, 0.7, 0.2]] });
    expect(at(100, 30)).toBe(0);
    expect(at(107, 30)).toBe(0); // the outside of the bend is round
    for (let x = 30; x < 100; x++) expect(at(x, Math.round(80 - ((x - 20) * 50) / 80))).toBe(0);
  });

  it("applies opacity once where lines overlap", () => {
    const line: NonNullable<ScriptOp["drawn"]>[number] = [0, 0, 0.5, 0.2, 2, 0.5, 0.2];
    const at = paint({ drawn: [line, line, line], opacity: 0.5 });
    // Painted three times over, it would be 32.
    expect(Math.abs(at(100, 50) - 128)).toBeLessThanOrEqual(2);
  });

  it("refuses to draw a script that has not been run", () => {
    expect(() => paint({})).toThrow(/has not been run/);
  });
});
