// A person's feedback for the local pages (docs/plans/web-ui.md, P5). Read from and written to the
// run folders only: nothing of it leaves this computer, and no model sees it.
import { readFileSync } from "node:fs";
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
import type { RunHead } from "./run-head.ts";
import { findRun, type Runs } from "./runs.ts";

/** What the Critic's comparison of a version is checked by. */
type Compared = RunHead["iterations"][number];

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

/**
 * The versions the run painted, for checking preferences against the Critic: from its record, or,
 * for a run stopped part way that wrote none, from its iteration files, as the atelier shows them.
 */
async function iterationsOf(runs: Runs, name: string, dir: string): Promise<Compared[]> {
  const head = await runs.head(name);
  if (head !== null) return head.iterations;
  return versionsIn(dir).flatMap((n) => {
    try {
      const file = join(dir, `iter-${String(n).padStart(2, "0")}.json`);
      return [JSON.parse(readFileSync(file, "utf8")) as Compared];
    } catch {
      return [];
    }
  });
}

/** The feedback that stands for the run now in a folder. */
async function standing(
  runs: Runs,
  name: string,
  dir: string,
): Promise<Omit<RunFeedback, "versions">> {
  const { entries, skipped } = readFeedback(dir, runs.runId(name));
  const { ratings, preferences } = currentFeedback(entries);
  // Most runs have no preference, and then nothing of their record is needed.
  const iterations = preferences.length > 0 ? await iterationsOf(runs, name, dir) : [];
  return { ratings, preferences, skipped, agreement: agreement(preferences, iterations) };
}

/** The versions feedback may name: as `exportableVersions`, which reads the whole record. */
async function versionsOf(runs: Runs, name: string, dir: string): Promise<number[]> {
  const parent = (await runs.summary(name))?.parent ?? null;
  // Only a run that branched can have a version 0.
  return parent === null ? versionsIn(dir) : exportableVersions(dir);
}

export async function runFeedback(runs: Runs, name: string): Promise<RunFeedback | undefined> {
  const dir = findRun(runs.dir, name);
  if (dir === undefined) return undefined;
  return {
    ...(await standing(runs, name, dir)),
    versions: await versionsOf(runs, name, dir),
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
export async function postFeedback(
  runs: Runs,
  name: string,
  input: unknown,
): Promise<FeedbackEntry> {
  const dir = findRun(runs.dir, name);
  if (dir === undefined) throw new FeedbackRefused(404, "実行が見つかりません");
  // Feedback is for finished work, and never reaches the models of a run that still goes.
  if ((await runs.summary(name))?.running) {
    throw new FeedbackRefused(409, "終わった実行にだけ評価を付けられます");
  }
  const versions = await versionsOf(runs, name, dir);
  return appendFeedback(dir, input, versions, new Date(), runs.runId(name));
}

/** For the history: preferences and agreement with the Critic over every run, with the counts. */
export interface FeedbackSummary {
  ratings: number;
  preferences: number;
  agreement: Agreement;
}

export async function feedbackSummary(runs: Runs): Promise<FeedbackSummary> {
  const summary: FeedbackSummary = {
    ratings: 0,
    preferences: 0,
    agreement: { agree: 0, total: 0 },
  };
  for (const name of runs.names()) {
    try {
      const f = await standing(runs, name, join(runs.dir, name));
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
