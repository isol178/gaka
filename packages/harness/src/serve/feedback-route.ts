// A person's feedback for the local pages (docs/plans/web-ui.md, P5). Read from and written to the
// run folders only: nothing of it leaves this computer, and no model sees it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { exportableVersions, versionsIn } from "../export.ts";
import {
  type Agreement,
  agreement,
  appendFeedback,
  currentFeedback,
  type FeedbackEntry,
  type PreferenceEntry,
  type RatingEntry,
  readFeedback,
} from "../feedback.ts";
import type { IterationRecord } from "../session.ts";
import { findRun, readRun } from "./runs.ts";

/** What the atelier shows of a run's feedback. */
export interface RunFeedback {
  ratings: RatingEntry[];
  preferences: PreferenceEntry[];
  /** Lines of feedback.jsonl that could not be read. */
  skipped: number;
  agreement: Agreement;
  /** The versions feedback may name. */
  versions: number[];
}

/** The runId of the run now in the folder, from its progress.json; undefined without one. */
function runIdOf(dir: string): string | undefined {
  try {
    const p = JSON.parse(readFileSync(join(dir, "progress.json"), "utf8")) as { runId?: unknown };
    return typeof p.runId === "string" ? p.runId : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The versions the run painted, for checking preferences against the Critic: from its record, or,
 * for a run stopped part way that wrote none, from its iteration files, as the atelier shows them.
 */
function iterationsOf(runsDir: string, name: string, dir: string): IterationRecord[] {
  const record = readRun(runsDir, name)?.record;
  if (record !== null && record !== undefined) return record.iterations;
  return versionsIn(dir).flatMap((n) => {
    try {
      const file = join(dir, `iter-${String(n).padStart(2, "0")}.json`);
      return [JSON.parse(readFileSync(file, "utf8")) as IterationRecord];
    } catch {
      return [];
    }
  });
}

export function runFeedback(runsDir: string, name: string): RunFeedback | undefined {
  const dir = findRun(runsDir, name);
  if (dir === undefined) return undefined;
  const { entries, skipped } = readFeedback(dir, runIdOf(dir));
  const { ratings, preferences } = currentFeedback(entries);
  const iterations = iterationsOf(runsDir, name, dir);
  return {
    ratings,
    preferences,
    skipped,
    agreement: agreement(preferences, iterations),
    versions: exportableVersions(dir),
  };
}

export class FeedbackRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Adds one entry, for a run that has ended. */
export function postFeedback(runsDir: string, name: string, input: unknown): FeedbackEntry {
  const dir = findRun(runsDir, name);
  if (dir === undefined) throw new FeedbackRefused(404, "実行が見つかりません");
  const run = readRun(runsDir, name);
  // Feedback is for finished work, and never reaches the models of a run that still goes.
  if (run?.summary.running) {
    throw new FeedbackRefused(409, "終わった実行にだけ評価を付けられます");
  }
  return appendFeedback(dir, input, exportableVersions(dir), new Date(), runIdOf(dir));
}

/** For the history: preferences and agreement with the Critic over every run, with the counts. */
export interface FeedbackSummary {
  ratings: number;
  preferences: number;
  agreement: Agreement;
}

export function feedbackSummary(runsDir: string): FeedbackSummary {
  const summary: FeedbackSummary = {
    ratings: 0,
    preferences: 0,
    agreement: { agree: 0, total: 0 },
  };
  let names: string[];
  try {
    names = readdirSync(runsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return summary;
  }
  for (const name of names) {
    try {
      const f = runFeedback(runsDir, name);
      if (f === undefined) continue;
      summary.ratings += f.ratings.length;
      summary.preferences += f.preferences.length;
      summary.agreement.agree += f.agreement.agree;
      summary.agreement.total += f.agreement.total;
    } catch {
      // A run that is being written or removed right now is left out, not the rest.
    }
  }
  return summary;
}
