import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Painting, parsePainting } from "@gaka/dsl";
import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { renderPainting } from "../src/node.ts";
import { brushSteps, type Ctx2D, renderReplayFrame } from "../src/render.ts";

function load(): Painting {
  const text = readFileSync(
    new URL("../../dsl/test/fixtures/valid/mountain-morning.json", import.meta.url),
    "utf8",
  );
  const r = parsePainting(text);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.painting;
}

function frameHash(p: Painting, draw: (ctx: Ctx2D) => void): string {
  const canvas = createCanvas(p.canvas.width, p.canvas.height);
  const ctx = canvas.getContext("2d");
  draw(ctx as unknown as Ctx2D);
  const rgba = ctx.getImageData(0, 0, p.canvas.width, p.canvas.height).data;
  return createHash("sha256").update(rgba).digest("hex");
}

describe("brush replay", () => {
  it("lists the ops of the chosen layers in painting order", () => {
    const p = load();
    const all = p.layers.map((l) => l.id);
    const steps = brushSteps(p, all);
    expect(steps).toHaveLength(p.layers.reduce((n, l) => n + l.ops.length, 0));
    expect(steps[0]).toEqual({ layer: p.layers[0]?.id, op: 0 });
    const last = p.layers.at(-1);
    expect(steps.at(-1)).toEqual({ layer: last?.id, op: (last?.ops.length ?? 0) - 1 });
    expect(brushSteps(p, [])).toEqual([]);
  });

  it("ends on exactly the finished picture, and every frame adds to the last", () => {
    const p = load();
    const steps = brushSteps(
      p,
      p.layers.map((l) => l.id),
    );
    const hashes = Array.from({ length: steps.length + 1 }, (_, n) =>
      frameHash(p, (ctx) => renderReplayFrame(ctx, p, steps, n)),
    );
    expect(hashes.at(-1)).toBe(renderPainting(p).pixelHash);
    // Frame 0 is the blank canvas, and every op adds something visible, so no two frames match.
    const blank: Painting = {
      ...p,
      layers: p.layers.map((l) => ({ ...l, ops: [] })) as unknown as Painting["layers"],
    };
    expect(hashes[0]).toBe(renderPainting(blank).pixelHash);
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it("keeps the other layers whole while one layer is repainted", () => {
    const p = load();
    const target = p.layers[1]?.id ?? "";
    const steps = brushSteps(p, [target]);
    const without: Painting = {
      ...p,
      layers: p.layers.map((l) => (l.id === target ? { ...l, ops: [] } : l)) as Painting["layers"],
    };
    expect(frameHash(p, (ctx) => renderReplayFrame(ctx, p, steps, 0))).toBe(
      renderPainting(without).pixelHash,
    );
    expect(frameHash(p, (ctx) => renderReplayFrame(ctx, p, steps, steps.length))).toBe(
      renderPainting(p).pixelHash,
    );
  });
});
