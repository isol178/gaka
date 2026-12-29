import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Painting, ScriptOp } from "@gaka/dsl";
import { createRng } from "@gaka/renderer";
import { describe, expect, it } from "vitest";
import { REPO_ROOT, runScript, type ScriptLimits } from "../src/index.ts";

const CANVAS = { width: 96, height: 64 };

const run = (code: string, limits: Partial<ScriptLimits> = {}, op: Partial<ScriptOp> = {}) =>
  runScript(
    { op: "script", code: code.split("\n") as ScriptOp["code"], palette: ["#000000"], ...op },
    CANVAS,
    7,
    limits,
  );

const errorOf = async (...args: Parameters<typeof run>) => {
  const r = await run(...args);
  return r.ok ? "no error" : r.error;
};

/** Returns a value from inside the sandbox by way of the error text. */
const peek = (expression: string) => errorOf(`throw new Error(String(${expression}));`);

describe.concurrent("runScript", () => {
  it("packs the lines, in units where the canvas's shorter side is 1", async () => {
    const code =
      "return [{ points: [[anchors.top.x, anchors.top.y, 0.1], [canvas.w, canvas.h, 0]] }];";
    expect(await run(code, {}, { anchors: { top: { x: 0.5, y: 0.25 } } })).toEqual({
      ok: true,
      drawn: [[0, 0.75, 0.25, 0.1, 1.5, 1, 0]],
    });
  });

  it("gives the lines saved in the sample painting", async () => {
    const file = join(REPO_ROOT, "packages/dsl/test/fixtures/valid/bare-tree-script.json");
    const painting = JSON.parse(readFileSync(file, "utf8")) as Painting;
    const ops = painting.layers.flatMap((l) =>
      l.ops.flatMap((o) => (o.op === "script" ? [o] : [])),
    );
    expect(ops).toHaveLength(2);
    for (const op of ops)
      expect(await runScript(op, painting.canvas, 1)).toEqual({ ok: true, drawn: op.drawn });
  });

  it("repeats its random numbers for a seed, also those of Math.random", async () => {
    const op: ScriptOp = {
      op: "script",
      palette: ["#000000"],
      code: [
        "return [{ points: [[random(), Math.random(), 0], [noise(1.5, 2.5) + 1, noise(3) + 1, 0]] }];",
      ],
    };
    const [a, again, other] = await Promise.all([7, 7, 8].map((s) => runScript(op, CANVAS, s)));
    expect(again).toEqual(a);
    expect(other).not.toEqual(a);
    const rng = createRng(7);
    const [x, y] = [rng(), rng()].map((v) => Math.round(v * 1e5) / 1e5);
    expect(a?.ok && a.drawn[0]?.slice(1, 3)).toEqual([x, y]);
  });

  it("counts a line that crosses the canvas with its points outside", async () => {
    expect((await run("return [{ points: [[-1, 0.5, 0.1], [3, 0.5, 0.1]] }];")).ok).toBe(true);
  });
});

describe.concurrent("a script that never ends or takes too much", () => {
  it.each([
    ["an endless loop", "while (true) {}"],
    [
      "an endless loop that catches everything",
      "while (true) { try { while (true) {} } catch {} }",
    ],
    ["a slow regular expression", "return /^(a+)+$/.test('a'.repeat(40) + 'b');"],
    ["an endless getter in the result", "return [{ get points() { while (true) {} } }];"],
  ])("is stopped after a fixed amount of work: %s", async (_what, code) => {
    // Plenty of time, so that only the amount of work can be what stops it.
    expect(await errorOf(code, { ticks: 200, wallMs: 20_000 })).toMatch(/did too much work/);
  });

  it.each([
    [
      "many searches",
      "const a = new Array(1e6).fill(0);\nfor (let i = 0; i < 1e5; i++) a.indexOf(1);\nreturn [];",
    ],
    ["one endless search", "const a = [];\na.length = 4294967295;\nreturn a.indexOf(1);"],
  ])("is killed when a built-in function cannot be interrupted: %s", async (_what, code) => {
    expect(await errorOf(code, { wallMs: 500 })).toMatch(/took too long/);
  });

  it.each([
    ["growing arrays", "const a = [];\nwhile (true) a.push(new Array(1000).fill(1));"],
    ["a huge string", "return 'x'.repeat(1e9);"],
    ["a huge array from a length", "return Array.from({ length: 1e9 });"],
    ["a huge filled array", "return new Array(4e8).fill(0);"],
    ["a huge typed array", "return new Uint8Array(1e9);"],
    ["a huge integer", "let b = 3n;\nfor (let i = 0; i < 40; i++) b = b * b;\nreturn [];"],
  ])("runs out of its own memory only: %s", async (_what, code) => {
    expect(await errorOf(code, { wallMs: 20_000 })).toMatch(/out of memory|too large/);
  });

  it("overflows its own stack only", async () => {
    expect(await errorOf("const f = () => f();\nreturn f();")).toMatch(/stack overflow/);
  });
});

describe.concurrent("what a script can reach", () => {
  it("has no way to files, the network, the clock or the process", async () => {
    const names =
      "process require fetch Date performance setTimeout console WebAssembly Worker navigator std os";
    const found = `${JSON.stringify(names.split(" "))}.filter((k) => k in globalThis).join() || "none"`;
    expect(await peek(found)).toBe("line 1: Error: none");
  });

  it("does not get out through a constructor", async () => {
    const code = "[].constructor.constructor('return typeof process + typeof require')()";
    expect(await peek(code)).toBe("line 1: Error: undefinedundefined");
  });

  it("cannot import", async () => {
    expect(await errorOf("import('fs');\nreturn [];")).toMatch(/not a function/);
  });
});

describe.concurrent("errors for the model", () => {
  const line = (points: string, rest = "") => `return [{ points: ${points}${rest} }];`;
  it.each([
    ["const a = 1;\nconst b = ;\nreturn [];", /^line 2: SyntaxError/],
    ["const a = 1;\n\nreturn foo(a);", /^line 3: ReferenceError: 'foo' is not defined/],
    ["throw 5;", /^threw 5/],
    ["const a = 1;", /must return an array/],
    ["return { toJSON() { return 5; } };", /must return an array/],
    ["JSON.stringify = () => 'oops';", /must return an array/],
    ["return [];", /returned no lines/],
    [line("[[0, 0, 1]]"), /line 0: needs "points" with at least 2/],
    [line("[[0, 0, 1], [0 / 0, 1, 1]]"), /line 0, point 1: must be .* got \[null,1,1\]/],
    [line("[[0, 0, 1], [1, 1]]"), /line 0, point 1: must be \[x, y, width\]/],
    [line("[[0, 0, 1], [1, 1, -1]]"), /width not negative/],
    [line("[[0, 0, 1], [1, 1, 1]]", ", color: 1"), /color must be a palette index from 0 to 0/],
    [line("[[500, 500, 1], [600, 600, 1]]"), /only 0 of 1 lines touch the canvas/],
  ])("%j", async (code, error) => {
    expect(await errorOf(code)).toMatch(error);
  });

  it("names the limits on lines and points", async () => {
    const many = "return Array.from({ length: 5 }, () => ({ points: [[0, 0, 1], [1, 1, 1]] }));";
    expect(await errorOf(many, { lines: 4 })).toMatch(/returned 5 lines; at most 4/);
    expect(await errorOf(many, { points: 9 })).toMatch(/more than 9 points/);
    expect(await errorOf(many, { output: 20 })).toMatch(/returned too much/);
  });
});

it("keeps the engine out of the renderer, which also runs in browsers", () => {
  const file = join(REPO_ROOT, "packages/renderer/package.json");
  expect(readFileSync(file, "utf8")).not.toContain("quickjs");
});
