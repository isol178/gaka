// The runs a local page may list and open (docs/plans/web-ui.md, P2). The files under runs/ are the
// only record (D3): a run started on the terminal shows up the same way as any other.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Progress } from "../progress.ts";
import { iterationImage } from "../recap.ts";
import { isRunning } from "../rewind.ts";
import type { ParentRef, SessionRecord } from "../session.ts";
import { recordCostUsd } from "../usage.ts";

/** Files of a run directory a page may read. Anything else is refused. */
export const RUN_FILE =
  /^(progress\.json|latest\.json|latest\.png|recap\.md|iter-\d{2}\.(png|json))$/;

/**
 * What the history shows for one run. A field is null when the run's files do not say: an old run
 * kept no models, and a run that ended badly may have only progress.json.
 */
export interface RunSummary {
  /** The folder name under runs/, which is also how the page asks for the run. */
  name: string;
  brief: string | null;
  /** The session's status once it ended, or the phase it is in while it runs. */
  state: string | null;
  running: boolean;
  iterations: number | null;
  finalScore: number | null;
  /** Profile ids per role. */
  models: { planner?: string; painter: string; critic: string } | null;
  /** The spend in USD at the prices the run recorded. */
  spentUsd: number | null;
  budgetUsd: number | null;
  /** The image of the finished painting (or the newest one so far), relative to the run. */
  image: string | null;
  parent: ParentRef | null;
  /** When the run's files last changed. */
  updatedAt: string;
}

export interface RunDetail {
  summary: RunSummary;
  /** session.json, once the session has written it. */
  record: SessionRecord | null;
  progress: Progress | null;
  /** The run's files the page may read, from RUN_FILE. */
  files: string[];
}

/** Reads a JSON file, or null when it is missing or broken (a run may still be writing it). */
function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * The directory of the run called `name`: only a folder directly under runsDir whose name is
 * exactly that. Anything else, a path or a name that is not there, is undefined.
 */
export function findRun(runsDir: string, name: string): string | undefined {
  if (!existsSync(runsDir)) return undefined;
  const match = readdirSync(runsDir, { withFileTypes: true }).find(
    (e) => e.isDirectory() && e.name === name,
  );
  return match === undefined ? undefined : join(runsDir, match.name);
}

function updatedAt(dir: string): Date {
  const times = ["progress.json", "session.json"]
    .map((f) => join(dir, f))
    .filter((f) => existsSync(f))
    .map((f) => statSync(f).mtimeMs);
  return new Date(Math.max(statSync(dir).mtimeMs, ...times));
}

function summarize(
  name: string,
  dir: string,
  record: SessionRecord | null,
  progress: Progress | null,
): RunSummary {
  const running = isRunning(progress?.phase);
  // A record still waiting for a person to pick the finished version is not the last word yet.
  const ended = record !== null && !running;
  const kept = record?.models ?? progress?.models;
  const finalIndex = record?.finalIteration ?? record?.iterations.at(-1)?.index;
  const finalImage = ended && finalIndex !== undefined ? iterationImage(finalIndex) : undefined;
  return {
    name,
    brief: record?.brief ?? progress?.brief ?? null,
    state: (ended ? record.status : progress?.phase) ?? null,
    running,
    iterations: (ended ? record.iterations.length : progress?.scores.length) ?? null,
    finalScore: (ended ? record.finalScore : undefined) ?? null,
    models:
      kept === undefined
        ? null
        : {
            ...(kept.planner !== undefined ? { planner: kept.planner.profile } : {}),
            painter: kept.painter.profile,
            critic: kept.critic.profile,
          },
    spentUsd: (ended ? recordCostUsd(record) : undefined) ?? progress?.spentUsd ?? null,
    budgetUsd: record?.limits?.budgetUsd ?? progress?.budgetUsd ?? null,
    image: finalImage ?? progress?.lastIterationImage ?? null,
    parent: record?.parent ?? progress?.parent ?? null,
    updatedAt: updatedAt(dir).toISOString(),
  };
}

/** Reads one run, or undefined when there is no run called `name`. */
export function readRun(runsDir: string, name: string): RunDetail | undefined {
  const dir = findRun(runsDir, name);
  if (dir === undefined) return undefined;
  const record = readJson<SessionRecord>(join(dir, "session.json"));
  const progress = readJson<Progress>(join(dir, "progress.json"));
  return {
    summary: summarize(name, dir, record, progress),
    record,
    progress,
    files: readdirSync(dir)
      .filter((f) => RUN_FILE.test(f))
      .sort(),
  };
}

/**
 * Every run under runsDir that has a record of either kind, newest first. Only the summaries: the
 * history must stay quick with many runs, so the pictures are fetched one by one as needed.
 */
export function listRuns(runsDir: string): RunSummary[] {
  if (!existsSync(runsDir)) return [];
  const summaries: RunSummary[] = [];
  for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(runsDir, entry.name);
    if (!existsSync(join(dir, "session.json")) && !existsSync(join(dir, "progress.json"))) continue;
    const run = readRun(runsDir, entry.name);
    if (run !== undefined) summaries.push(run.summary);
  }
  return summaries.sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.name.localeCompare(a.name),
  );
}
