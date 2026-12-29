import type { Painting, ScriptOp } from "@gaka/dsl";
import { deriveSeed } from "@gaka/renderer";
import { describe, expect, it } from "vitest";
import {
  runScript,
  runSession,
  ScriptedAdapter,
  type SessionConfig,
  scriptReport,
} from "../src/index.ts";
import { PAINTER_SCRIPT_SYSTEM, PAINTER_SYSTEM } from "../src/prompts.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const DOTS = "return [{ points: [[random(), 0.2, 0.01], [0.5, 0.5, 0.01]], color: 0 }];";
const script = (code = DOTS, more: object = {}) => ({
  op: "script",
  code: [code],
  palette: ["#223344"],
  ...more,
});
const fill = (color: string) => ({ op: "fill", color });
const painting = (layers: object[]) => ({ version: "0.1", canvas: CANVAS, layers });
const FIX = { score: 5, done: false, fixes: [{ layer: "sky", instruction: "Darken it." }] };
const DONE = { score: 8, done: true, fixes: [] };

async function run(replies: object[], critiques: object[], more: Partial<SessionConfig> = {}) {
  const turns = (list: object[]) => list.map((o) => ({ text: JSON.stringify(o) }));
  const painter = new ScriptedAdapter(profile("scripted"), turns(replies));
  const critic = new ScriptedAdapter(profile("scripted"), turns(critiques));
  const record = await runSession({
    brief: "Reeds",
    canvas: CANVAS,
    painter,
    critic,
    maxIterations: 3,
    maxRetries: 1,
    observation: "B",
    imageTokenBudget: 4000,
    scripts: true,
    ...more,
  });
  return { record, painter, critic };
}

const drawnIn = (p: Painting | undefined, layer: string) =>
  p?.layers.find((l) => l.id === layer)?.ops.flatMap((o) => (o.op === "script" ? [o.drawn] : []));

const drawnAs = async (layer: string, index: number) => {
  const r = await runScript(script() as ScriptOp, CANVAS, deriveSeed(CANVAS.seed, layer, index));
  return r.ok ? r.drawn : r.error;
};

describe("script ops in a session", () => {
  it("runs each with the seed of its place, whatever canvas or lines the model wrote", async () => {
    const reply = painting([
      { id: "sky", ops: [fill("#aabbcc"), script()] },
      { id: "reeds", ops: [script(DOTS, { drawn: "made up" })] },
    ]);
    const { record } = await run(
      [{ ...reply, canvas: { width: 900, height: 100, seed: 1 } }],
      [DONE],
    );
    expect(record.scripts).toBe(true);
    expect(drawnIn(record.finalPainting, "sky")).toEqual([await drawnAs("sky", 1)]);
    expect(drawnIn(record.finalPainting, "reeds")).toEqual([await drawnAs("reeds", 0)]);
  });

  it("sends an error back with the place in the reply, not in the painting", async () => {
    const first = painting([
      { id: "sky", ops: [fill("#aabbcc")] },
      { id: "reeds", ops: [script()] },
    ]);
    const bad = { layers: [{ id: "reeds", ops: [fill("#111111"), script("return nope;")] }] };
    const good = { layers: [{ id: "reeds", ops: [fill("#111111"), script()] }] };
    const { record, painter } = await run([first, bad, good], [FIX, DONE]);
    expect(record.status).toBe("done");
    expect(record.iterations[1]?.rejected).toEqual([
      [expect.stringMatching(/^\/layers\/0\/ops\/1\/code: .*nope/)],
    ]);
    expect(painter.requests[2]?.prompt).toContain("/layers/0/ops/1/code: ");
  });

  it("shows the Painter its code but never the lines", async () => {
    const first = painting([
      { id: "sky", ops: [fill("#aabbcc")] },
      { id: "reeds", ops: [script()] },
    ]);
    const { record, painter } = await run(
      [first, { layers: [{ id: "sky", ops: [fill("#8899aa")] }] }],
      [FIX, DONE],
    );
    expect(painter.requests[1]?.prompt).toContain(JSON.stringify(script()));
    expect(painter.requests.map((r) => r.system + r.prompt).join()).not.toContain('"drawn"');
    expect(drawnIn(record.finalPainting, "reeds")).toEqual(
      drawnIn(record.iterations[0]?.painting, "reeds"),
    );
  });

  it("offers the op only when it is on, or the starting picture has one", async () => {
    const plain = painting([{ id: "sky", ops: [fill("#aabbcc")] }]);
    const off = await run([plain], [DONE], { scripts: false });
    expect(off.painter.requests[0]?.system).toBe(PAINTER_SYSTEM);
    expect(off.record).not.toHaveProperty("scripts");

    const from = painting([
      { id: "sky", ops: [fill("#aabbcc"), script(DOTS, { drawn: [[0, 0, 0, 0.1, 1, 1, 0]] })] },
    ]) as unknown as Painting;
    const revised = { layers: [{ id: "sky", ops: [script()] }] };
    const on = await run([revised], [DONE], {
      scripts: false,
      from: { painting: from, note: "Redraw it." },
    });
    expect(on.painter.requests[0]?.system).toBe(PAINTER_SCRIPT_SYSTEM);
    expect(drawnIn(on.record.finalPainting, "sky")).toEqual([await drawnAs("sky", 0)]);
  });

  it("gives the Painter the line of the code that failed", async () => {
    const c = cassette("script-retry");
    const painter = new ScriptedAdapter(profile("scripted"), c.painter);
    await runSession({
      brief: "Reeds",
      canvas: CANVAS,
      painter,
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      maxIterations: 1,
      maxRetries: 1,
      observation: "B",
      imageTokenBudget: 4000,
      scripts: true,
    });
    expect(painter.requests[1]?.prompt).toMatch(/\/layers\/1\/ops\/0\/code: line 2: .*sway/);
  });
});

describe("the extent of script ops", () => {
  const wide = { width: 200, height: 100, seed: 0 };
  const lines = (drawn: number[][]) =>
    scriptReport({
      ...painting([{ id: "tree", ops: [fill("#aabbcc"), script(DOTS, { drawn })] }]),
      canvas: wide,
    } as unknown as Painting);

  it("is in ratios of the canvas, with the width of the lines", () => {
    expect(lines([[0, 0.5, 0.5, 0.1, 1.5, 0.75, 0.1]])).toEqual([
      { layer: "tree", op: 1, lines: 1, box: { x: 0.23, y: 0.45, w: 0.55, h: 0.35 }, past: {} },
    ]);
  });

  it("counts the lines past each edge", () => {
    const [report] = lines([
      [0, 1, 1.2, 0, 1, 0.5, 0],
      [0, 1, 0.5, 0, 0.8, -0.25, 0],
      [0, 1, 0.5, 0, 2.5, -0.1, 0],
    ]);
    expect(report?.past).toEqual({ top: 2, right: 1, bottom: 1 });
    expect(report?.box).toEqual({ x: 0.4, y: -0.25, w: 0.85, h: 1.45 });
  });

  it("goes to the Critic, and is left out of a picture without scripts", async () => {
    const tall = "return [{ points: [[0.5, 0.9, 0.02], [0.5, -0.2, 0.01]], color: 0 }];";
    const first = painting([{ id: "sky", ops: [fill("#aabbcc")] }]);
    const { record, critic } = await run(
      [first, { layers: [{ id: "tree", ops: [script(tall)] }] }],
      [FIX, DONE],
    );
    const [before, after] = critic.requests.map((r) => r.prompt);
    expect(before).not.toContain('"scripts"');
    expect(after).toContain('"past":{"top":1}');
    expect(after).toContain("Going past an edge is often meant");
    expect(record.iterations[1]?.metrics.scripts).toHaveLength(1);
  });
});
