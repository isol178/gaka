import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { type Painting, parsePainting } from "@gaka/dsl";
import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { registerFonts, renderPainting } from "../src/node.ts";
import type { Ctx2D } from "../src/render.ts";
import { BrushReplay, replayFrames, type Stroke } from "../src/replay.ts";

const FIXTURES = new URL("../../dsl/test/fixtures/valid/", import.meta.url);

function load(name = "mountain-morning.json"): Painting {
  const r = parsePainting(readFileSync(new URL(name, FIXTURES), "utf8"));
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.painting;
}

function sheet(p: Painting) {
  const canvas = createCanvas(p.canvas.width, p.canvas.height);
  const ctx = canvas.getContext("2d");
  return {
    ctx: ctx as unknown as Ctx2D,
    hash: () => {
      const rgba = ctx.getImageData(0, 0, p.canvas.width, p.canvas.height).data;
      return createHash("sha256").update(rgba).digest("hex");
    },
  };
}

function finish(brush: BrushReplay): Stroke[] {
  const strokes: Stroke[] = [];
  for (let s = brush.next(); s !== undefined; s = brush.next()) strokes.push(s);
  return strokes;
}

const idsOf = (p: Painting) => p.layers.map((l) => l.id);
type Layers = Painting["layers"];
/** The painting with only these layers, the last one with only its first ops. */
const upTo = (p: Painting, layers: number, ops: number): Painting => ({
  ...p,
  layers: p.layers
    .slice(0, layers)
    .map((l, i) => (i === layers - 1 ? { ...l, ops: l.ops.slice(0, ops) } : l)) as Layers,
});

/** Overlapping lines: more than one frame of them. */
const drawn = Array.from({ length: 1200 }, (_, i) => {
  const x = (i * 0.37) % 1;
  return [i % 2, x, 0.1, 0.02, 1 - x, 0.5, 0.01, x, 0.9, 0.02];
}) as [number, number, number, number, ...number[]][];
const withLines = (opacity: number, lines = drawn): Painting => {
  const p = load();
  const grass = {
    id: "grass",
    ops: [{ op: "script", palette: ["#224422", "#88aa66"], code: ["x"], opacity, drawn: lines }],
  };
  const [first, ...rest] = p.layers;
  return { ...p, layers: [first, grass, ...rest] as unknown as Layers };
};

describe("a brush replay", () => {
  it.each(readdirSync(FIXTURES))("ends on exactly the picture of %s", (name) => {
    const p = load(name);
    registerFonts();
    const s = sheet(p);
    const brush = new BrushReplay(s.ctx, p, idsOf(p));
    const ops = p.layers.reduce((n, l) => n + l.ops.length, 0);
    expect(brush.progress).toEqual({ painted: 0, of: ops });
    finish(brush);
    expect(brush.progress).toEqual({ painted: ops, of: ops });
    expect(s.hash()).toBe(renderPainting(p).pixelHash);
  });

  it("starts on the blank ground, and adds one op to the last frame each time", () => {
    const p = load();
    const s = sheet(p);
    const brush = new BrushReplay(s.ctx, p, idsOf(p));
    const at = (layers: number, ops: number) => renderPainting(upTo(p, layers, ops)).pixelHash;
    expect(s.hash()).toBe(at(1, 0));
    p.layers.forEach((l, i) => {
      l.ops.forEach((_, op) => {
        expect(brush.next()).toEqual({ layer: l.id, op });
        expect(s.hash()).toBe(at(i + 1, op + 1));
      });
    });
    expect(brush.next()).toBeUndefined();
    expect(brush.done).toBe(true);
  });

  it("takes off the layers above a repainted one, and puts each back in one frame", () => {
    const p = load();
    const [, target, ...above] = p.layers;
    if (target === undefined || above.length === 0) throw new Error("three layers expected");
    const s = sheet(p);
    const brush = new BrushReplay(s.ctx, p, [target.id]);
    expect(s.hash()).toBe(renderPainting({ ...p, layers: [p.layers[0]] as Layers }).pixelHash);
    expect(finish(brush)).toEqual([
      ...target.ops.map((_, op) => ({ layer: target.id, op })),
      ...above.map((l) => ({ layer: l.id })),
    ]);
    expect(brush.progress).toEqual({ painted: target.ops.length, of: target.ops.length });
    expect(s.hash()).toBe(renderPainting(p).pixelHash);
  });

  it.each([1, 0.5])(
    "divides the many lines of a script op of opacity %s over frames",
    (opacity) => {
      const p = withLines(opacity);
      const s = sheet(p);
      const brush = new BrushReplay(s.ctx, p, ["grass"]);
      const seen = [s.hash()];
      const strokes = finish({
        next: () => {
          const stroke = brush.next();
          if (stroke?.op !== undefined) seen.push(s.hash());
          return stroke;
        },
      } as BrushReplay);
      expect(strokes.filter((x) => x.op !== undefined)).toHaveLength(4);
      expect(new Set(seen).size).toBe(5);
      expect(s.hash()).toBe(renderPainting(p).pixelHash);
    },
  );
});

describe("the position of a brush replay", () => {
  it("can be set forward and back, and the replay goes on from there", () => {
    const p = withLines(0.5);
    const s = sheet(p);
    const all = p.layers.reduce((n, l) => n + l.ops.length, 0);
    const brush = new BrushReplay(s.ctx, p, idsOf(p));
    const at: string[] = [];
    for (let n = 0; n <= all; n++) {
      brush.seek(n);
      expect(brush.progress).toEqual({ painted: n, of: all });
      at.push(s.hash());
    }
    expect(at.at(-1)).toBe(renderPainting(p).pixelHash);
    // Back, also from the middle of the lines of a script op.
    const script = p.layers[0]?.ops.length ?? 0;
    brush.seek(script);
    brush.next();
    for (const n of [script, all, 1, script + 1, 0]) {
      brush.seek(n);
      expect(s.hash()).toBe(at[n]);
    }
    finish(brush);
    expect(s.hash()).toBe(at.at(-1));
  });

  it("leaves the layers that are not replayed where they belong", () => {
    const p = load();
    const [, target] = p.layers;
    if (target === undefined) throw new Error("two layers expected");
    const s = sheet(p);
    const brush = new BrushReplay(s.ctx, p, [target.id]);
    const start = s.hash();
    brush.seek(target.ops.length);
    expect(brush.done).toBe(true);
    expect(s.hash()).toBe(renderPainting(p).pixelHash);
    brush.seek(0);
    expect(s.hash()).toBe(start);
  });
});

describe("a brush replay of a reply that is still arriving", () => {
  it("goes on from what is painted, and waits with the layers above", () => {
    const p = load();
    const [first, second] = p.layers;
    if (first === undefined || second === undefined) throw new Error("two layers expected");
    const s = sheet(p);
    const old: Painting = {
      ...p,
      layers: p.layers.map((l, i) =>
        i === 1 ? { ...l, ops: [{ op: "fill", color: "#ff0000" }] } : l,
      ) as Layers,
    };
    // A revision of the first two layers. Only the first op of the first one has come.
    const arriving = (ops: number): Painting => ({
      ...old,
      layers: old.layers.map((l, i) =>
        i === 0 ? { ...l, ops: first.ops.slice(0, ops) } : l,
      ) as Layers,
    });
    const brush = new BrushReplay(s.ctx, arriving(1), [first.id], { partial: true });
    expect(finish(brush)).toEqual([{ layer: first.id, op: 0 }]);
    brush.update(arriving(first.ops.length), [first.id], { partial: true });
    expect(finish(brush)).toHaveLength(first.ops.length - 1);
    // The second layer comes: its old picture was never put back, so nothing is painted twice.
    brush.update(p, [first.id, second.id]);
    expect(finish(brush)[0]).toEqual({ layer: second.id, op: 0 });
    expect(s.hash()).toBe(renderPainting(p).pixelHash);
  });

  it("goes back to where a newer state differs", () => {
    const p = load();
    const s = sheet(p);
    const [first] = p.layers;
    if (first === undefined) throw new Error("a layer expected");
    const wrong: Painting = {
      ...p,
      layers: p.layers.map((l, i) =>
        i === 1 ? { ...l, ops: [{ op: "fill", color: "#ff0000" }] } : l,
      ) as Layers,
    };
    const brush = new BrushReplay(s.ctx, wrong, idsOf(wrong));
    finish(brush);
    brush.update(p, idsOf(p));
    expect(brush.progress.painted).toBe(first.ops.length);
    expect(brush.next()).toEqual({ layer: p.layers[1]?.id, op: 0 });
    finish(brush);
    expect(s.hash()).toBe(renderPainting(p).pixelHash);
  });

  it("paints a script op once it has been run, and does not begin again for the same one", () => {
    const p = withLines(0.5);
    const s = sheet(p);
    // Until the reply is complete a script has one line without width (previewOp).
    const early = withLines(0.5, [[0, 0, 0, 0, 0, 0, 0]] as unknown as typeof drawn);
    const brush = new BrushReplay(s.ctx, early, idsOf(p), { partial: true });
    finish(brush);
    brush.update(p, idsOf(p));
    expect(brush.next()?.layer).toBe("grass");
    // In the middle of its lines, the same painting comes once more.
    brush.update(structuredClone(p), idsOf(p));
    expect(finish(brush).filter((x) => x.layer === "grass")).toHaveLength(3);
    expect(s.hash()).toBe(renderPainting(p).pixelHash);
  });
});

describe("replayFrames", () => {
  it.each([
    ["every layer", (p: Painting) => idsOf(p)],
    ["one layer, with others above it", (p: Painting) => idsOf(p).slice(1, 2)],
    ["no layer", () => []],
  ])("counts the frames there will be: %s", (_, layers) => {
    for (const p of [load(), withLines(1), withLines(0.5, drawn.slice(0, 3)), withLines(1, [])]) {
      expect(replayFrames(p, layers(p))).toBe(
        finish(new BrushReplay(sheet(p).ctx, p, layers(p))).length,
      );
    }
  });
});
