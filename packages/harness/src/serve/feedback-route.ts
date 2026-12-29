// A person's feedback for the local pages (docs/plans/web-ui.md, P5). Read from and written to the
// run folders only: nothing of it leaves this computer, and no model sees it.
import { readdirSync } from "node:fs";
import { exportableVersions } from "../export.ts";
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

export function runFeedback(runsDir: string, name: string): RunFeedback | undefined {
  const dir = findRun(runsDir, name);
  if (dir === undefined) return undefined;
  const { entries, skipped } = readFeedback(dir);
  const { ratings, preferences } = currentFeedback(entries);
  const iterations = readRun(runsDir, name)?.record?.iterations ?? [];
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
  return appendFeedback(dir, input, exportableVersions(dir));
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
