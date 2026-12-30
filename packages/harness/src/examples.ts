// Worked examples of briefs (docs/plans/web-ui.md, P4): a brief, a canvas size and a finished
// painting that a real run made, with the models it used, what it cost and how many iterations it
// took. Only real runs become examples, so nothing here is made up. The painting is kept as DSL and
// drawn when shown, so no image is stored.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Painting, validatePainting } from "@gaka/dsl";
import { EXAMPLE_CATEGORIES, type ExampleCategory, type ExampleModels } from "./examples-plan.ts";
import { REPO_ROOT } from "./paths.ts";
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
  /** The finished painting, as the run left it. */
  painting: Painting;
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
  const checked = validatePainting(v.painting);
  if (!checked.ok) fail(`絵が DSL の検証を通りません: ${checked.errors.slice(0, 3).join("; ")}`);
  const painting = (checked as { ok: true; painting: Painting }).painting;
  const canvas = v.canvas as Example["canvas"] | undefined;
  if (canvas?.width !== painting.canvas.width || canvas?.height !== painting.canvas.height) {
    fail("canvas が絵の大きさと違います");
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
  if (v.gaka !== undefined && !isGakaVersion(v.gaka)) fail("gaka のバージョンが読めません");
  return v as unknown as Example;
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

/**
 * An example from a finished run: its brief, its finished painting, the models and the cost it
 * recorded. A run that did not end with a painting, or kept no prices, cannot be one, since an
 * example only shows what really happened.
 */
export function exampleFromRun(
  runDir: string,
  meta: { id: string; title: string; category: string },
): Example {
  const file = join(runDir, "session.json");
  if (!existsSync(file)) throw new ExampleError("この実行には session.json がありません");
  const record = JSON.parse(readFileSync(file, "utf8")) as SessionRecord;
  const painting = record.finalPainting;
  if (painting === undefined) throw new ExampleError("この実行には完成した絵がありません");
  if (record.models === undefined) {
    throw new ExampleError("この実行はモデルと単価を記録していないので、費用を出せません");
  }
  const unmetered = hasUnmetered(record.models);
  const costUsd = recordCostUsd(record);
  if (costUsd === undefined && !unmetered) throw new ExampleError("この実行の費用を出せません");
  const { planner, painter, critic } = record.models;
  const example: Example = {
    id: meta.id,
    title: meta.title,
    category: meta.category as ExampleCategory,
    brief: record.brief,
    canvas: { width: painting.canvas.width, height: painting.canvas.height },
    painting,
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
