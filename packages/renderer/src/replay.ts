import type { Op, Painting, ScriptOp } from "@gaka/dsl";
import { type Ctx2D, renderPartial, scriptPen } from "./render.ts";

/** How many points of a script op's lines one frame paints, so that a frame takes about 15 ms. */
const FRAME_POINTS = 1000;

/** How many lines of a script op one frame paints: they differ in length, but mostly not by much. */
function linesInFrame(op: ScriptOp): number {
  const lines = op.drawn ?? [];
  const points = lines.reduce((n, l) => n + (l.length - 1) / 3, 0);
  return Math.ceil((lines.length * FRAME_POINTS) / points) || 1;
}

/** What a frame painted: an op or a part of it, or without `op` a whole layer that did not change. */
export interface Stroke {
  layer: string;
  op?: number;
}

/** One op of the painting, in painting order. */
interface Unit {
  layer: string;
  op: number;
  what: Op;
  /** Names everything that decides how it looks, but for the picture under it. */
  key: string;
  /** Whether its layer is replayed op by op. */
  replayed: boolean;
}

/** The regions an op paints in, its own and those of the paint inside its letters. */
const regionsOf = (op: Op): (string | undefined)[] => [
  "region" in op ? op.region : undefined,
  ...(op.op === "text" ? (op.paint ?? []).map((o) => o.region) : []),
];

function unitsOf(p: Painting, layers: readonly string[]): Unit[] {
  const replayed = new Set(layers);
  return p.layers.flatMap((l) =>
    l.ops.map((what, op) => {
      const regions = regionsOf(what).map((name) => name && p.regions?.[name]);
      // The code of a script decides its lines, so how many there are and the first one are enough
      // to tell whether it has been run: all of them can be megabytes.
      const lines = what.op === "script" && [what.drawn?.length, what.drawn?.[0]];
      const written = JSON.stringify(what, (k, v: unknown) => (k === "drawn" ? undefined : v));
      const key = JSON.stringify([p.canvas, l.id, op, written, lines, regions]);
      return { layer: l.id, op, what, key, replayed: replayed.has(l.id) };
    }),
  );
}

/** How many frames a BrushReplay of these layers has, worked out without painting any. */
export function replayFrames(p: Painting, layers: readonly string[]): number {
  const units = unitsOf(p, layers);
  const first = units.findIndex((u) => u.replayed);
  if (first < 0) return 0;
  let frames = 0;
  let whole: string | undefined;
  for (const { replayed, layer, what } of units.slice(first)) {
    if (replayed) {
      frames +=
        what.op === "script"
          ? Math.max(1, Math.ceil((what.drawn?.length ?? 0) / linesInFrame(what)))
          : 1;
    } else if (layer !== whole) frames++;
    whole = replayed ? undefined : layer;
  }
  return frames;
}

/**
 * Paints a painting on a canvas stroke by stroke: each frame adds to what is there, so it costs one
 * op and not the whole picture. The layers under the lowest one replayed are there from the start,
 * the replayed ones are painted op by op, and a layer above them that did not change comes back in
 * one frame. Everything is painted in painting order, so the last frame is what render() draws.
 */
export class BrushReplay {
  private units: Unit[] = [];
  /** How many of them are on the canvas. */
  private painted = 0;
  /** Goes on with a script op of which only some lines are on the canvas. */
  private pen: ((count: number) => boolean) | undefined;
  /** The end of what may be painted now. */
  private end = 0;

  private readonly ctx: Ctx2D;
  private p: Painting;

  constructor(
    ctx: Ctx2D,
    p: Painting,
    layers: readonly string[],
    opts: { partial?: boolean } = {},
  ) {
    this.ctx = ctx;
    this.p = p;
    this.plan(p, layers, opts.partial === true);
    const first = this.units.findIndex((u) => u.replayed);
    this.restart(first < 0 ? this.end : first);
  }

  /** The ops replayed one by one, and how many of them are on the canvas. */
  get progress(): { painted: number; of: number } {
    const count = (units: Unit[]) => units.filter((u) => u.replayed).length;
    const begun = this.painted + (this.pen === undefined ? 0 : 1);
    return { painted: count(this.units.slice(0, begun)), of: count(this.units) };
  }

  /** Whether everything is on the canvas that may be. */
  get done(): boolean {
    return this.painted >= this.end;
  }

  /**
   * Goes on with a newer state of the same painting, as when a reply is still arriving. What is on
   * the canvas and still holds stays; where the two differ, the canvas goes back to that point.
   * `partial` holds back the layers above the last one replayed, which may still change.
   */
  update(p: Painting, layers: readonly string[], opts: { partial?: boolean } = {}): void {
    const before = this.units;
    const begun = this.painted + (this.pen === undefined ? 0 : 1);
    this.plan(p, layers, opts.partial === true);
    let same = 0;
    while (same < begun && before[same]?.key === this.units[same]?.key) same++;
    if (same < begun) this.restart(same);
  }

  /**
   * Goes to where the first `count` replayed ops are on the canvas, all at once. Forward it paints
   * only what is missing; back it has to begin again. At the last one everything above them is there
   * too, so the picture is whole.
   */
  seek(count: number): void {
    let to = 0;
    for (let left = count; to < this.end; to++) {
      if (this.units[to]?.replayed && left-- <= 0) break;
    }
    if (this.pen !== undefined || to < this.painted) this.restart(to);
    else {
      this.paint(this.painted, to);
      this.painted = to;
    }
  }

  /** Paints the next frame. Returns what it painted, or undefined when nothing is left. */
  next(): Stroke | undefined {
    const unit = this.units[this.painted];
    if (unit === undefined || this.done) return undefined;
    if (!unit.replayed) {
      const from = this.painted;
      while (this.painted < this.end && this.units[this.painted]?.layer === unit.layer)
        this.painted++;
      this.paint(from, this.painted);
      return { layer: unit.layer };
    }
    if (unit.what.op === "script") {
      this.pen ??= scriptPen(this.ctx, unit.what, this.p.canvas);
      const last = this.pen(linesInFrame(unit.what));
      if (last) {
        this.pen = undefined;
        this.painted++;
      }
    } else {
      this.paint(this.painted, ++this.painted);
    }
    return { layer: unit.layer, op: unit.op };
  }

  private plan(p: Painting, layers: readonly string[], partial: boolean): void {
    this.p = p;
    this.units = unitsOf(p, layers);
    this.end = partial ? this.units.findLastIndex((u) => u.replayed) + 1 : this.units.length;
  }

  /** Paints the ground and the first `count` ops, all at once. */
  private restart(count: number): void {
    this.pen = undefined;
    this.painted = count;
    this.paint(0, count, true);
  }

  private paint(from: number, to: number, background = false): void {
    const ops = new Set(this.units.slice(from, to).map((u) => `${u.layer}\u0000${u.op}`));
    renderPartial(this.ctx, this.p, (layer, op) => ops.has(`${layer}\u0000${op}`), { background });
  }
}
