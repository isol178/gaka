// Runs the code of a script op in QuickJS (ADR 0008). Imported by the worker only: some built-in
// functions cannot be interrupted from here, so the thread must be one that can be killed.
import releaseSync from "@jitl/quickjs-wasmfile-release-sync";
import {
  DefaultIntrinsics,
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSSyncVariant,
} from "quickjs-emscripten-core";

export interface ScriptLimits {
  /** Time for one script, in milliseconds. Only for code that `ticks` cannot stop. */
  wallMs: number;
  /**
   * How often QuickJS may ask whether to go on; it asks after a fixed amount of work. Unlike time,
   * this stops the same code at the same point on every computer.
   */
  ticks: number;
  memoryMb: number;
  stackKb: number;
  lines: number;
  points: number;
  /** Characters of JSON the result may take. */
  output: number;
}

export interface ScriptJob {
  code: readonly string[];
  /** In the units of the code, like the canvas: the canvas's shorter side is 1. */
  anchors: Record<string, { x: number; y: number }>;
  canvas: { w: number; h: number };
  seed: number;
  /** Colors in the op's palette. */
  colors: number;
  limits: ScriptLimits;
}

/** Lines as [color, x, y, width, x, y, width, ...]: the op's `drawn`. */
export type ScriptResult = { ok: true; drawn: number[][] } | { ok: false; error: string };

const no = (error: string): ScriptResult => ({ ok: false, error });

// The package's types describe its CommonJS build, where the variant is under "default"; Node loads
// the ES module, whose default export is the variant itself.
const variant = releaseSync as unknown as QuickJSSyncVariant;

/** WebAssembly measures memory in pages of 64 KiB. */
const PAGES_PER_MB = 16;

/**
 * random(), noise() and a seeded Math.random, computed inside the sandbox. random() is the
 * renderer's generator (prng.ts), so models that write Math.random out of habit stay reproducible.
 */
const prelude = (seed: number) => `(() => {
  const mix = (a) => {
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const seed = ${seed >>> 0};
  let state = seed;
  const random = () => mix((state = (state + 0x6d2b79f5) >>> 0));
  const at = (x, y) => mix((seed ^ Math.imul(x, 374761393) ^ Math.imul(y, 668265263)) >>> 0) * 2 - 1;
  const ease = (k) => k * k * (3 - 2 * k);
  const between = (a, b, k) => a + (b - a) * k;
  const noise = (x, y = 0) => {
    const left = Math.floor(x), top = Math.floor(y), kx = ease(x - left), ky = ease(y - top);
    return between(
      between(at(left, top), at(left + 1, top), kx),
      between(at(left, top + 1), at(left + 1, top + 1), kx),
      ky,
    );
  };
  Math.random = random;
  Object.assign(globalThis, { random, noise });
})()`;

/** What went wrong, for the model that wrote the code, with the line it wrote. */
function describe(thrown: unknown): string {
  const e = (typeof thrown === "object" && thrown !== null ? thrown : {}) as Record<
    string,
    unknown
  >;
  const line = /script:(\d+)/.exec(String(e.stack ?? ""))?.[1];
  const what =
    "message" in e ? `${String(e.name)}: ${String(e.message)}` : `threw ${String(thrown)}`;
  return `${line === undefined ? "" : `line ${line}: `}${what}`.slice(0, 200);
}

/** Runs the code and checks what it returned. The result is untrusted until it has been checked. */
export async function prepareSandbox(
  limits: ScriptLimits,
): Promise<(job: ScriptJob) => ScriptResult> {
  // The limit has to be on the WebAssembly memory: QuickJS's own setMemoryLimit does not hold for
  // arrays that keep growing, which took over 1 GB in a trial.
  const wasmMemory = new WebAssembly.Memory({
    initial: 16 * PAGES_PER_MB,
    maximum: limits.memoryMb * PAGES_PER_MB,
  });
  const quickjs = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory }));
  return (job) => {
    const runtime = quickjs.newRuntime();
    let ticks = 0;
    let stopped = false;
    // Larger, and deep recursion overflows the stack of the host instead.
    runtime.setMaxStackSize(limits.stackKb * 1024);
    runtime.setInterruptHandler(() => {
      ticks++;
      stopped = ticks > limits.ticks;
      return stopped;
    });
    const vm = runtime.newContext({
      intrinsics: { ...DefaultIntrinsics, Date: false, Promise: false },
    });
    vm.unwrapResult(vm.evalCode(prelude(job.seed)));
    // The function opens on the first line of the code, so that line numbers are the model's own.
    const args = `${JSON.stringify(job.anchors)}, ${JSON.stringify(job.canvas)}`;
    const result = vm.evalCode(
      `JSON.stringify((function (anchors, canvas) {${job.code.join("\n")}\n})(${args}))`,
      "script",
    );
    if (stopped) return no("did too much work and was stopped; use fewer or shorter loops");
    if (result.error) return no(describe(vm.dump(result.error)));
    if (vm.typeof(result.value) !== "string") return no("must return an array of lines");
    const text = vm.getString(result.value);
    if (text.length > limits.output) return no("returned too much; use fewer lines or points");
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return no("must return an array of lines");
    }
    return toDrawn(value, job);
  };
}

/** Checks the returned lines and packs them the way the op keeps them. */
export function toDrawn(value: unknown, { canvas, colors, limits }: ScriptJob): ScriptResult {
  if (!Array.isArray(value)) return no("must return an array of lines");
  if (value.length === 0) return no("returned no lines");
  if (value.length > limits.lines)
    return no(`returned ${value.length} lines; at most ${limits.lines} allowed`);
  const drawn: number[][] = [];
  let points = 0;
  let seen = 0;
  for (const [i, line] of value.entries()) {
    const at = `returned line ${i}`;
    const { points: own, color = 0 } = (line ?? {}) as { points?: unknown; color?: unknown };
    if (!Array.isArray(own) || own.length < 2)
      return no(`${at}: needs "points" with at least 2 points`);
    if (typeof color !== "number" || !Number.isInteger(color) || color < 0 || color >= colors)
      return no(`${at}: color must be a palette index from 0 to ${colors - 1}, got ${show(color)}`);
    points += own.length;
    if (points > limits.points) return no(`returned more than ${limits.points} points in all`);
    const bad = own.findIndex(
      (p) => !(Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) && p[2] >= 0),
    );
    if (bad >= 0)
      return no(
        `${at}, point ${bad}: must be [x, y, width], finite and width not negative, got ${show(own[bad])}`,
      );
    // By its extent: a line may cross the picture with all its points outside.
    const reaches = (axis: 0 | 1, size: number) =>
      own.some((p) => p[axis] <= size) && own.some((p) => p[axis] >= 0);
    if (reaches(0, canvas.w) && reaches(1, canvas.h)) seen++;
    // Five decimals: a twentieth of a pixel on the largest canvas. "+ 0" turns -0 into 0.
    drawn.push([color, ...(own.flat() as number[]).map((v) => Math.round(v * 1e5) / 1e5 + 0)]);
  }
  if (seen < value.length / 2)
    return no(
      `only ${seen} of ${value.length} lines touch the canvas (x 0 to ${canvas.w}, y 0 to ${canvas.h})`,
    );
  return { ok: true, drawn };
}

const show = (v: unknown) => (JSON.stringify(v) ?? String(v)).slice(0, 60);
