// Worked examples of briefs (docs/plans/web-ui.md, P4): a brief, a canvas size and a finished
// painting that a real run made, with the models it used, what it cost and how many iterations it
// took. Only real runs become examples, so nothing here is made up. The painting is kept as DSL and
// drawn when shown, so no image is stored. The lines of its scripts are left out too, since they made
// files of several MB: they are computed again before drawing and checked against a hash (ADR 0008).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Painting, validatePainting } from "@gaka/dsl";
import { EXAMPLE_CATEGORIES, type ExampleCategory, type ExampleModels } from "./examples-plan.ts";
import { loadVersion, versionsIn } from "./export.ts";
import { REPO_ROOT } from "./paths.ts";
import { drawScripts, hasScripts, withoutDrawn } from "./script/painting.ts";
import type { SessionRecord } from "./session.ts";
import { hasUnmetered, recordCostUsd } from "./usage.ts";
import { type GakaVersion, isGakaVersion } from "./version.ts";

export { EXAMPLE_CATEGORIES, type ExampleCategory, paintCommand } from "./examples-plan.ts";

export const EXAMPLES_DIR = join(REPO_ROOT, "config/examples");

export interface Example {
  /** The file name without .json: lower case letters, digits and hyphens. */
  id: string;
  title: string;
  category: ExampleCategory;
  brief: string;
  canvas: { width: number; height: number };
  /** The finished painting, without the lines of its scripts. To render it, use `drawExample`. */
  painting: Painting;
  /** SHA-256 of the lines the scripts gave in the run. Present when the painting has scripts. */
  drawnSha256?: string;
  /** The versions before the finished one, oldest first, to show how it was revised. */
  earlier?: { painting: Painting; drawnSha256?: string }[];
  /** Profile ids per role. */
  models: ExampleModels;
  /** An estimate at the prices the run recorded, in USD. Absent only when `unmetered`. */
  costUsd?: number;
  /** Painted through a Claude Code workflow, which gives no token counts, so the cost is unknown. */
  unmetered?: true;
  iterations: number;
  /** The day the run was painted, YYYY-MM-DD. */
  paintedOn: string;
  /** Which Gaka painted it. Absent for a run from before it was kept. */
  gaka?: GakaVersion;
}

export class ExampleError extends Error {}

const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Checks an example file's content; throws ExampleError with the reason. */
export function parseExample(value: unknown, id: string): Example {
  const v = (value ?? {}) as Record<string, unknown>;
  const fail = (why: string): never => {
    throw new ExampleError(`${id}: ${why}`);
  };
  if (!ID.test(id)) fail("id は英小文字、数字、ハイフンだけにしてください");
  if (v.id !== id) fail("ファイル名と id が違います");
  for (const key of ["title", "brief", "paintedOn"] as const) {
    if (typeof v[key] !== "string" || (v[key] as string).trim() === "") fail(`${key} がありません`);
  }
  if (typeof v.category !== "string" || !(v.category in EXAMPLE_CATEGORIES)) {
    fail(`category は ${Object.keys(EXAMPLE_CATEGORIES).join("、")} のどれかです`);
  }
  const canvas = v.canvas as Example["canvas"] | undefined;
  const check = (one: { painting?: unknown; drawnSha256?: unknown }) => {
    const checked = validatePainting(one.painting, { scripts: "undrawn" });
    if (!checked.ok) {
      return fail(`絵が DSL の検証を通りません: ${checked.errors.slice(0, 3).join("; ")}`);
    }
    const { painting } = checked;
    if (drawnLines(painting).some((lines) => lines !== undefined)) {
      fail("script の drawn は作例に含めません");
    }
    const hash = one.drawnSha256;
    if (hasScripts(painting) ? !/^[0-9a-f]{64}$/.test(String(hash)) : hash !== undefined) {
      fail("drawnSha256 は script のある作例にだけ、64桁の16進数で書きます");
    }
    if (canvas?.width !== painting.canvas.width || canvas?.height !== painting.canvas.height) {
      fail("canvas が絵の大きさと違います");
    }
  };
  check(v);
  if (v.earlier !== undefined) {
    if (!Array.isArray(v.earlier) || v.earlier.length === 0) fail("earlier は途中の版の配列です");
    for (const one of v.earlier as unknown[]) check((one ?? {}) as Record<string, unknown>);
  }
  const models = v.models as Example["models"] | undefined;
  if (typeof models?.painter !== "string" || typeof models?.critic !== "string") {
    fail("models に painter と critic がありません");
  }
  if (v.unmetered === true) {
    if (v.costUsd !== undefined) fail("unmetered の作例に costUsd は書けません");
  } else if (typeof v.costUsd !== "number" || !(v.costUsd >= 0)) fail("costUsd がありません");
  if (!Number.isInteger(v.iterations) || (v.iterations as number) < 1)
    fail("iterations がありません");
  if (v.gaka !== undefined && !isGakaVersion(v.gaka)) fail("gaka のバージョンを読み取れません");
  return v as unknown as Example;
}

/** The lines of each script op, in the order they are painted; undefined for one not run yet. */
const drawnLines = (p: Painting) =>
  p.layers.flatMap((l) => l.ops.flatMap((o) => (o.op === "script" ? [o.drawn] : [])));

const hashDrawn = (p: Painting): string =>
  createHash("sha256")
    .update(JSON.stringify(drawnLines(p)))
    .digest("hex");

/**
 * The painting of an example, ready to render. Runs its scripts again and throws when their lines
 * are not those of the run, as a new version of the script engine could cause.
 */
export async function drawExample(
  e: Pick<Example, "id" | "painting" | "drawnSha256">,
  { parallel = 4 }: { parallel?: number } = {},
): Promise<Painting> {
  if (!hasScripts(e.painting)) return e.painting;
  const drawn = await drawScripts(e.painting, { parallel });
  if (!drawn.ok) throw new ExampleError(`${e.id}: ${drawn.errors.slice(0, 3).join("; ")}`);
  if (hashDrawn(drawn.value) !== e.drawnSha256) {
    throw new ExampleError(`${e.id}: スクリプトの線が、作例を保存したときと違います`);
  }
  return drawn.value;
}

/** The versions of an example in order, ready to render; only the finished one when it has no others. */
export async function drawVersions(e: Example): Promise<Painting[]> {
  const drawn: Painting[] = [];
  for (const one of [...(e.earlier ?? []), e]) drawn.push(await drawExample({ id: e.id, ...one }));
  return drawn;
}

/** Every example in the folder, by id, and the files that could not be read, with why. */
export function loadExamples(dir = EXAMPLES_DIR): {
  examples: Example[];
  errors: { file: string; error: string }[];
} {
  if (!existsSync(dir)) return { examples: [], errors: [] };
  const examples: Example[] = [];
  const errors: { file: string; error: string }[] = [];
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    try {
      const value: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
      examples.push(parseExample(value, file.slice(0, -".json".length)));
    } catch (err) {
      errors.push({ file, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { examples, errors };
}

/** The examples of a folder as last read, with the sha256 of each one's file by its id. */
export interface ReadExamples extends ReturnType<typeof loadExamples> {
  hashes: Map<string, string>;
}

/**
 * Reads the examples of a folder, and again only once a file in it was added, removed or changed:
 * checking a painting against the DSL is slow, and the pages ask for the examples many times.
 */
export function exampleReader(dir = EXAMPLES_DIR): () => ReadExamples {
  let last: { files: string; read: ReadExamples } | undefined;
  return () => {
    const names = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
    const files = names
      .sort()
      .map((f) => {
        const { mtimeMs, size } = statSync(join(dir, f));
        return `${f}:${mtimeMs}:${size}`;
      })
      .join("\n");
    if (last?.files !== files) {
      const read = loadExamples(dir);
      const hashes = new Map(
        read.examples.map((e) => [
          e.id,
          createHash("sha256")
            .update(readFileSync(join(dir, `${e.id}.json`), "utf8"))
            .digest("hex"),
        ]),
      );
      last = { files, read: { ...read, hashes } };
    }
    return last.read;
  };
}

/** A painting as an example keeps it: without the lines of its scripts, but with their hash. */
const kept = (painting: Painting) => ({
  painting: withoutDrawn(painting),
  ...(hasScripts(painting) ? { drawnSha256: hashDrawn(painting) } : {}),
});

/**
 * An example from a finished run: its brief, its finished painting, the models and the cost it
 * recorded. A run that did not end with a painting, or kept no prices, cannot be one, since an
 * example only shows what really happened. With a version, that iteration's painting is taken
 * instead of the finished one; the cost and the iteration count stay those of the whole run. With
 * `earlier`, the versions before it are kept too.
 */
export function exampleFromRun(
  runDir: string,
  meta: { id: string; title: string; category: string; version?: number; earlier?: boolean },
): Example {
  const file = join(runDir, "session.json");
  if (!existsSync(file)) throw new ExampleError("この実行には session.json がありません");
  const record = JSON.parse(readFileSync(file, "utf8")) as SessionRecord;
  if (record.finalPainting === undefined) {
    throw new ExampleError("この実行には完成した絵がありません");
  }
  // Iteration 0 is the painting a branch started from, which another run made.
  if (meta.version === 0) throw new ExampleError("反復 0 は分岐元の絵なので、作例にできません");
  const painting =
    meta.version === undefined ? record.finalPainting : loadVersion(runDir, meta.version).painting;
  if (record.models === undefined) {
    throw new ExampleError("この実行はモデルと単価を記録していないので、費用を出せません");
  }
  const unmetered = hasUnmetered(record.models);
  const costUsd = recordCostUsd(record);
  if (costUsd === undefined && !unmetered) throw new ExampleError("この実行の費用を出せません");
  const { planner, painter, critic } = record.models;
  const have = versionsIn(runDir);
  const last = meta.version ?? record.finalIteration ?? have.at(-1) ?? 0;
  const before = meta.earlier
    ? have.filter((n) => n < last).map((n) => kept(loadVersion(runDir, n).painting))
    : [];
  const example: Example = {
    id: meta.id,
    title: meta.title,
    category: meta.category as ExampleCategory,
    brief: record.brief,
    canvas: { width: painting.canvas.width, height: painting.canvas.height },
    ...kept(painting),
    ...(before.length > 0 ? { earlier: before } : {}),
    models: {
      ...(planner !== undefined ? { planner: planner.profile } : {}),
      painter: painter.profile,
      critic: critic.profile,
    },
    ...(costUsd === undefined ? { unmetered: true } : { costUsd: Number(costUsd.toFixed(4)) }),
    iterations: record.iterations.length,
    paintedOn: paintedOn(runDir),
    ...(record.gaka !== undefined ? { gaka: record.gaka } : {}),
  };
  return parseExample(example, meta.id);
}

/** The day a run was painted, from its folder name (runs/<ISO time>) or else today. */
function paintedOn(runDir: string): string {
  const m = /(\d{4}-\d{2}-\d{2})T/.exec(runDir);
  return m?.[1] ?? new Date().toISOString().slice(0, 10);
}

/** Writes an example to the folder as <id>.json. */
export function writeExample(example: Example, dir = EXAMPLES_DIR): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${example.id}.json`);
  writeFileSync(path, `${JSON.stringify(example, null, 2)}\n`);
  return path;
}
