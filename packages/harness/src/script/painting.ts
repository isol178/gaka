// Script ops as part of a painting: running them, and keeping their lines away from the models.
import type { Layer, Op, Painting, ScriptOp } from "@gaka/dsl";
import { deriveSeed } from "@gaka/renderer";
import { runScript, type ScriptResult } from "./run.ts";

const mapOps = (layer: Layer, change: (op: Op) => Op): Layer => ({
  ...layer,
  ops: layer.ops.map(change),
});

export const hasScripts = (p: Painting): boolean =>
  p.layers.some((l) => l.ops.some((o) => o.op === "script"));

/** The op as its author wrote it. Only the harness writes `drawn` (ADR 0008). */
function undrawn(op: Op): Op {
  if (op.op !== "script" || !("drawn" in op)) return op;
  const { drawn: _, ...written } = op;
  return written;
}

/** The painting as a model is shown it: with the code, without the lines it returned. */
export const withoutDrawn = (p: Painting): Painting =>
  hasScripts(p)
    ? { ...p, layers: p.layers.map((l) => mapOps(l, undrawn)) as Painting["layers"] }
    : p;

/** A layer of a model's reply, not checked yet, without any `drawn` the model made up. */
export function layerWithoutDrawn(layer: unknown): unknown {
  const ops = (layer as { ops?: unknown } | null)?.ops;
  if (!Array.isArray(ops)) return layer;
  const isScript = (o: unknown) => (o as { op?: unknown } | null)?.op === "script";
  if (!ops.some(isScript)) return layer;
  return { ...(layer as object), ops: ops.map((o) => (isScript(o) ? undrawn(o as Op) : o)) };
}

/** One line without width: it draws nothing, and holds the op's place among the others. */
const NOTHING: NonNullable<ScriptOp["drawn"]> = [[0, 0, 0, 0, 0, 0, 0]];

/**
 * An op for a preview of a reply that is still arriving. A script only runs once the reply is
 * complete. Until then it draws nothing but keeps its place, since the strokes of the ops after it
 * depend on their number in the layer.
 */
export const previewOp = (op: unknown): unknown =>
  (op as { op?: unknown } | null)?.op === "script" ? { ...(op as object), drawn: NOTHING } : op;

/**
 * Runs the scripts that have no lines yet: those of layers a revision left alone keep theirs. Each
 * has the seed of its place in the painting, like the strokes of any op, so the order they run in
 * changes nothing. One runs at a time unless `parallel` says more: side by side they are slower,
 * and a script of a model near the time limit could fail for it.
 */
export async function drawScripts(
  p: Painting,
  { parallel = 1 }: { parallel?: number } = {},
): Promise<{ ok: true; value: Painting } | { ok: false; errors: string[] }> {
  const waiting = p.layers.flatMap((layer, li) =>
    layer.ops.flatMap((op, oi) =>
      op.op === "script" && op.drawn === undefined ? [{ op, layer, li, oi }] : [],
    ),
  );
  const results = new Map<string, ScriptResult>();
  const next = async () => {
    for (let job = waiting.shift(); job !== undefined; job = waiting.shift()) {
      const seed = deriveSeed(p.canvas.seed, job.layer.id, job.oi);
      results.set(`${job.li}/${job.oi}`, await runScript(job.op, p.canvas, seed));
    }
  };
  await Promise.all(Array.from({ length: parallel }, next));
  const errors: string[] = [];
  const layers: Layer[] = [];
  for (const [li, layer] of p.layers.entries()) {
    const ops: Op[] = [];
    for (const [oi, op] of layer.ops.entries()) {
      const r = results.get(`${li}/${oi}`);
      if (op.op !== "script" || r === undefined) ops.push(op);
      else if (r.ok) ops.push({ ...op, drawn: r.drawn as NonNullable<ScriptOp["drawn"]> });
      else errors.push(`/layers/${li}/ops/${oi}/code: ${r.error}`);
    }
    layers.push({ ...layer, ops });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { ...p, layers: layers as Painting["layers"] } };
}

type Edge = "top" | "right" | "bottom" | "left";

/** Where the lines of one script op ended up, for the Critic. */
export interface ScriptExtent {
  layer: string;
  /** The op's number in its layer, from 0. */
  op: number;
  lines: number;
  /** The box around all lines, in 0..1 of the canvas like any region; beyond that is off the canvas. */
  box: { x: number; y: number; w: number; h: number };
  /** How many lines go past each edge of the canvas. Edges that none crosses are left out. */
  past: Partial<Record<Edge, number>>;
}

const round = (v: number) => Math.round(v * 100) / 100;

function extentOf(drawn: number[][], canvas: Painting["canvas"]) {
  const unit = Math.min(canvas.width, canvas.height);
  const [w, h] = [canvas.width / unit, canvas.height / unit];
  const all = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const past: ScriptExtent["past"] = {};
  for (const [, ...points] of drawn) {
    const line = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (let i = 0; i + 2 < points.length; i += 3) {
      const [x = 0, y = 0, width = 0] = points.slice(i, i + 3);
      line.left = Math.min(line.left, (x - width / 2) / w);
      line.right = Math.max(line.right, (x + width / 2) / w);
      line.top = Math.min(line.top, (y - width / 2) / h);
      line.bottom = Math.max(line.bottom, (y + width / 2) / h);
    }
    all.left = Math.min(all.left, line.left);
    all.right = Math.max(all.right, line.right);
    all.top = Math.min(all.top, line.top);
    all.bottom = Math.max(all.bottom, line.bottom);
    const crossed: [Edge, boolean][] = [
      ["top", line.top < 0],
      ["right", line.right > 1],
      ["bottom", line.bottom > 1],
      ["left", line.left < 0],
    ];
    for (const [edge, yes] of crossed) if (yes) past[edge] = (past[edge] ?? 0) + 1;
  }
  const box = {
    x: round(all.left),
    y: round(all.top),
    w: round(all.right - all.left),
    h: round(all.bottom - all.top),
  };
  return { box, past };
}

/** The extent of every script op. Code that misses its place is no error, so only this shows it. */
export const scriptReport = (p: Painting): ScriptExtent[] =>
  p.layers.flatMap((l) =>
    l.ops.flatMap((o, op) =>
      o.op === "script" && o.drawn !== undefined && o.drawn.length > 0
        ? [{ layer: l.id, op, lines: o.drawn.length, ...extentOf(o.drawn, p.canvas) }]
        : [],
    ),
  );
