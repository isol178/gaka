// Rewind and branch (roadmap item 4): start a new run from an iteration of an earlier one, and
// trace a run back through the runs it branched from. Only reads files; no model is called.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { validatePainting } from "@gaka/dsl";
import type { Critique } from "./critique.ts";
import type { Plan } from "./plan.ts";
import type { IterationRecord, ParentRef, SessionRecord, StartFrom } from "./session.ts";

const ITER_FILE = /^iter-(\d{2,})\.json$/;

export interface LoadedStart {
  from: StartFrom;
  /** The earlier run's brief, when its session.json is there. */
  brief?: string;
}

/** One step back along a run's line: where it started, and that iteration's score when known. */
export interface LineageStep extends ParentRef {
  score?: number;
}

/** How a run directory is written in a record: relative to `base` when inside it. */
function runLabel(runDir: string, base: string): string {
  const rel = relative(base, resolve(runDir));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) ? rel : resolve(runDir);
}

function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/**
 * Reads the starting point for `gaka paint --from`. `path` is an iteration file (iter-NN.json) or
 * a run directory, which means its last iteration. Throws with a message for the person when the
 * file is missing or does not hold a valid painting.
 */
export function loadStart(path: string, opts: { note?: string; base: string }): LoadedStart {
  let file = path;
  if (existsSync(path) && statSync(path).isDirectory()) {
    const last = readdirSync(path)
      .filter((f) => ITER_FILE.test(f))
      .sort()
      .at(-1);
    if (last === undefined) throw new Error(`${path} has no iter-NN.json to start from`);
    file = join(path, last);
  }
  const iteration = readJson<IterationRecord>(file);
  if (iteration === undefined) throw new Error(`${file} does not exist`);
  const checked = validatePainting(iteration.painting);
  if (!checked.ok) {
    throw new Error(`${file} does not hold a valid painting: ${checked.errors.join("; ")}`);
  }
  const index = Number(ITER_FILE.exec(basename(file))?.[1] ?? iteration.index);
  const runDir = dirname(file);
  const session = readJson<SessionRecord>(join(runDir, "session.json"));
  const plan = session?.plan ?? readJson<Plan>(join(runDir, "plan.json"));
  const critique: Critique | undefined = Array.isArray(iteration.critique?.fixes)
    ? iteration.critique
    : undefined;
  const from: StartFrom = {
    painting: checked.painting,
    ...(critique !== undefined ? { critique } : {}),
    ...(opts.note !== undefined ? { note: opts.note } : {}),
    ...(plan !== undefined ? { plan } : {}),
    ...(Array.isArray(iteration.unsettled?.open) && Array.isArray(iteration.unsettled.deferred)
      ? { unsettled: iteration.unsettled }
      : {}),
    parent: { run: runLabel(runDir, opts.base), iteration: index },
  };
  return { from, ...(session?.brief !== undefined ? { brief: session.brief } : {}) };
}

/**
 * The runs a record branched from, nearest first, read from each parent's session.json under
 * `base`. Stops at a run that is gone, at a loop, or after 50 steps.
 */
export function lineage(record: SessionRecord, base: string): LineageStep[] {
  const steps: LineageStep[] = [];
  const seen = new Set<string>();
  let ref = record.parent;
  while (ref !== undefined && steps.length < 50 && !seen.has(ref.run)) {
    seen.add(ref.run);
    const runDir = resolve(base, ref.run);
    const it = readJson<IterationRecord>(
      join(runDir, `iter-${String(ref.iteration).padStart(2, "0")}.json`),
    );
    const score = it?.critique?.score;
    steps.push({ ...ref, ...(typeof score === "number" ? { score } : {}) });
    ref = readJson<SessionRecord>(join(runDir, "session.json"))?.parent;
  }
  return steps;
}
