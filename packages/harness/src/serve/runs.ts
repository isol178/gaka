// The runs a local page may list and open (docs/plans/web-ui.md, P2). The files under runs/ are the
// only record (D3): a run started on the terminal shows up the same way as any other.
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { pngSize } from "../model/types.ts";
import type { Progress } from "../progress.ts";
import { iterationImage } from "../recap.ts";
import { isRunning } from "../rewind.ts";
import type { ParentRef, SessionRecord } from "../session.ts";
import { hasUnmetered, recordCostUsd } from "../usage.ts";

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
  /** The size of that image, so a page can keep its place free; null when there is none to read. */
  imageSize: { width: number; height: number } | null;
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

/**
 * When a run last changed, by its record files. The folder's own time only when it has none:
 * it also changes when something else is put in it, such as an export.
 */
export function runTime(dir: string): number {
  const times = ["progress.json", "session.json"]
    .map((f) => join(dir, f))
    .filter((f) => existsSync(f))
    .map((f) => statSync(f).mtimeMs);
  return times.length > 0 ? Math.max(...times) : statSync(dir).mtimeMs;
}

function updatedAt(dir: string): Date {
  return new Date(runTime(dir));
}

/** A session.json that has the parts the pages read; anything else counts as no record. */
function asRecord(value: unknown): SessionRecord | null {
  const r = value as Partial<SessionRecord> | null;
  return r !== null && typeof r === "object" && Array.isArray(r.iterations) && r.usage !== undefined
    ? (r as SessionRecord)
    : null;
}

/** A progress.json that has the parts the pages read; anything else counts as no progress. */
function asProgress(value: unknown): Progress | null {
  const p = value as Partial<Progress> | null;
  return p !== null &&
    typeof p === "object" &&
    typeof p.phase === "string" &&
    Array.isArray(p.scores)
    ? (p as Progress)
    : null;
}

/** How long progress without a pid may go unchanged before its run counts as stopped. */
export const STALE_PROGRESS_MS = 60 * 60 * 1000;

/**
 * Whether a run whose progress says it goes was in fact stopped part way: the process that wrote
 * the progress is gone, or, for progress that kept no pid, it has not changed for an hour.
 * Such a run's phase is never written again, so without this it would go on forever.
 */
export function isAbandoned(progress: Progress | null, progressFile: string, now = Date.now()) {
  if (progress === null || !(isRunning(progress.phase) || progress.phase === "choosing_final"))
    return false;
  if (progress.pid === undefined) {
    return existsSync(progressFile) && now - statSync(progressFile).mtimeMs > STALE_PROGRESS_MS;
  }
  try {
    process.kill(progress.pid, 0);
    return false;
  } catch (err) {
    // EPERM: the process is there, it belongs to someone else.
    return (err as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** The size of a PNG file in pixels, from its first bytes only; null for a file that is not one. */
function imageSizeOf(path: string): { width: number; height: number } | null {
  const head = Buffer.alloc(24);
  try {
    const fd = openSync(path, "r");
    try {
      if (readSync(fd, head, 0, 24, 0) < 24) return null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
  if (head.toString("latin1", 1, 4) !== "PNG" || head.toString("latin1", 12, 16) !== "IHDR")
    return null;
  return pngSize(head);
}

function summarize(
  name: string,
  dir: string,
  record: SessionRecord | null,
  progress: Progress | null,
): RunSummary {
  // A run waiting for a person to pick the finished version has written session.json, but its
  // result is not the last word yet, so it still counts as going.
  const abandoned = isAbandoned(progress, join(dir, "progress.json"));
  const running =
    !abandoned && (isRunning(progress?.phase) || progress?.phase === "choosing_final");
  const ended = record !== null && !running;
  // While a run goes, its progress is the newer word on everything it holds.
  const kept = running ? progress?.models : (record?.models ?? progress?.models);
  const finalIndex = record?.finalIteration ?? record?.iterations.at(-1)?.index;
  const candidate = ended && finalIndex !== undefined ? iterationImage(finalIndex) : undefined;
  // Version 0 of a branched run is the earlier run's picture; this run has no file for it.
  const finalImage =
    candidate !== undefined && existsSync(join(dir, candidate)) ? candidate : undefined;
  const newest = progress?.lastIterationImage;
  const image = ended
    ? (finalImage ?? null)
    : newest !== undefined && existsSync(join(dir, newest))
      ? newest
      : null;
  return {
    name,
    brief: (running ? progress?.brief : (record?.brief ?? progress?.brief)) ?? null,
    state: (ended ? record.status : abandoned ? "interrupted" : progress?.phase) ?? null,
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
    // Records from before the models were kept still have the spend their limits worked out.
    spentUsd: hasUnmetered(kept)
      ? null
      : ((ended ? (recordCostUsd(record) ?? record.limits?.spentUsd) : undefined) ??
        progress?.spentUsd ??
        null),
    budgetUsd: (running ? progress?.budgetUsd : record?.limits?.budgetUsd) ?? null,
    image,
    imageSize: image === null ? null : imageSizeOf(join(dir, image)),
    parent: (running ? progress?.parent : (record?.parent ?? progress?.parent)) ?? null,
    updatedAt: updatedAt(dir).toISOString(),
  };
}

/** Reads one run, or undefined when there is no run called `name`. */
export function readRun(runsDir: string, name: string): RunDetail | undefined {
  const dir = findRun(runsDir, name);
  if (dir === undefined) return undefined;
  const progress = asProgress(readJson(join(dir, "progress.json")));
  // A session.json in a run that is painting is left over from an earlier run in the same folder:
  // a session writes it only at its end, or just before asking which version is finished.
  const record = isRunning(progress?.phase) ? null : asRecord(readJson(join(dir, "session.json")));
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
    try {
      const run = readRun(runsDir, entry.name);
      if (run !== undefined) summaries.push(run.summary);
    } catch {
      // A run that is being written or removed right now is left out of this list, not the rest.
    }
  }
  return summaries.sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.name.localeCompare(a.name),
  );
}
