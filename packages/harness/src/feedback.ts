// A person's view of finished runs (docs/plans/web-ui.md, P5, D15): good or bad for a run or a
// version, which of two versions they like better, and, apart from the pictures, what they think
// of the pages. Kept apart from the Critic's scores, so that it can check them, and never shown to
// a model. Each run keeps its own in feedback.jsonl, one line per entry, only ever added to.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { baseOf } from "./rewind.ts";
import type { IterationRecord } from "./session.ts";

export const FEEDBACK_FILE = "feedback.jsonl";
/** What a person thinks of the pages, for all runs, in the runs folder. */
export const UI_FEEDBACK_FILE = "ui-feedback.jsonl";
export const MAX_FEEDBACK_CHARS = 1000;

export type Rating = "good" | "bad";

interface Stamped {
  id: string;
  /** When it was given, ISO 8601. */
  at: string;
}

/** Which run of the folder an entry is about: a folder painted in again holds several. */
interface OfRun {
  /** The runId of progress.json when it was given; absent for a run that kept none. */
  run?: string;
}

/** Good or bad, for the whole run (version null) or one version. */
export interface RatingEntry extends Stamped, OfRun {
  kind: "rating";
  version: number | null;
  rating: Rating;
  note?: string;
}

/** Which of two versions a person likes better; null when they could not choose. */
export interface PreferenceEntry extends Stamped, OfRun {
  kind: "preference";
  versions: [number, number];
  picked: number | null;
  note?: string;
}

/** Takes back an earlier entry. */
export interface WithdrawEntry extends Stamped, OfRun {
  kind: "withdraw";
  target: string;
}

export type FeedbackEntry = RatingEntry | PreferenceEntry | WithdrawEntry;

export interface UiFeedback extends Stamped {
  note: string;
  /** The page it was given on, as the address shows it. */
  page?: string;
}

export class FeedbackError extends Error {}

type Unstamped<T> = T extends Stamped ? Omit<T, "id" | "at" | "run"> : never;

function noteOf(value: unknown): { note?: string } {
  if (value === undefined || value === null || value === "") return {};
  if (typeof value !== "string") throw new FeedbackError("ひとことは文字列で指定してください");
  const note = value.trim();
  if (note.length > MAX_FEEDBACK_CHARS) {
    throw new FeedbackError(`ひとことは ${MAX_FEEDBACK_CHARS} 字までです`);
  }
  return note === "" ? {} : { note };
}

/**
 * Checks what a page sent as one entry for a run whose versions are `versions`. Throws
 * FeedbackError, with the reason for a person, for anything else.
 */
export function parseFeedback(input: unknown, versions: readonly number[]) {
  const v = (input ?? {}) as Record<string, unknown>;
  const version = (n: unknown): number => {
    if (typeof n !== "number" || !versions.includes(n)) {
      throw new FeedbackError(`反復 ${String(n)} はこの実行にありません`);
    }
    return n;
  };
  if (v.kind === "rating") {
    if (v.rating !== "good" && v.rating !== "bad") {
      throw new FeedbackError("良し悪しは good か bad です");
    }
    const entry: Unstamped<RatingEntry> = {
      kind: "rating",
      version: v.version === null || v.version === undefined ? null : version(v.version),
      rating: v.rating,
      ...noteOf(v.note),
    };
    return entry;
  }
  if (v.kind === "preference") {
    const pair = v.versions;
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new FeedbackError("比べた2つの版を指定してください");
    }
    const [a, b] = [version(pair[0]), version(pair[1])];
    if (a === b) throw new FeedbackError("同じ版どうしは比べられません");
    if (v.picked !== null && v.picked !== a && v.picked !== b) {
      throw new FeedbackError("選んだ版は、比べた2つのどちらかです");
    }
    const entry: Unstamped<PreferenceEntry> = {
      kind: "preference",
      versions: [a, b],
      picked: v.picked as number | null,
      ...noteOf(v.note),
    };
    return entry;
  }
  if (v.kind === "withdraw") {
    if (typeof v.target !== "string" || v.target === "") {
      throw new FeedbackError("取り消す評価を指定してください");
    }
    const entry: Unstamped<WithdrawEntry> = { kind: "withdraw", target: v.target };
    return entry;
  }
  throw new FeedbackError("評価の種類は rating、preference、withdraw のどれかです");
}

function stamp<T extends object>(entry: T, now: Date): T & Stamped {
  return { id: randomUUID(), at: now.toISOString(), ...entry };
}

/** Checks one entry and adds it to the run's feedback.jsonl, marked with the run it is about. */
export function appendFeedback(
  runDir: string,
  input: unknown,
  versions: readonly number[],
  now = new Date(),
  run?: string,
): FeedbackEntry {
  const entry = stamp(
    { ...parseFeedback(input, versions), ...(run !== undefined ? { run } : {}) },
    now,
  ) as FeedbackEntry;
  appendFileSync(join(runDir, FEEDBACK_FILE), `${JSON.stringify(entry)}\n`);
  return entry;
}

function isEntry(v: unknown): v is FeedbackEntry {
  const e = v as Partial<FeedbackEntry> | null;
  if (e === null || typeof e !== "object" || typeof e.id !== "string") return false;
  if (e.kind === "rating") return e.rating === "good" || e.rating === "bad";
  if (e.kind === "preference") return Array.isArray(e.versions) && e.versions.length === 2;
  return e.kind === "withdraw" && typeof e.target === "string";
}

/**
 * Every entry in order, with the count of lines that could not be read and were skipped. With
 * `run`, only the entries about that run of the folder: one painted in again keeps the earlier
 * run's feedback, which is not about the new pictures.
 */
export function readFeedback(
  runDir: string,
  run?: string,
): { entries: FeedbackEntry[]; skipped: number } {
  const file = join(runDir, FEEDBACK_FILE);
  if (!existsSync(file)) return { entries: [], skipped: 0 };
  const entries: FeedbackEntry[] = [];
  let skipped = 0;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const value: unknown = JSON.parse(line);
      if (!isEntry(value)) skipped++;
      else if (value.run === run) entries.push(value);
    } catch {
      skipped++;
    }
  }
  return { entries, skipped };
}

/**
 * The feedback that stands: the newest rating of each version (and of the whole run), the newest
 * preference of each pair, without those taken back. A new entry for the same thing corrects the
 * earlier one, so nothing is ever rewritten.
 */
export function currentFeedback(entries: readonly FeedbackEntry[]): {
  ratings: RatingEntry[];
  preferences: PreferenceEntry[];
} {
  const withdrawn = new Set(entries.flatMap((e) => (e.kind === "withdraw" ? [e.target] : [])));
  const ratings = new Map<string, RatingEntry>();
  const preferences = new Map<string, PreferenceEntry>();
  for (const e of entries) {
    if (e.kind === "rating") ratings.set(String(e.version), e);
    if (e.kind === "preference") {
      const key = [...e.versions].sort((a, b) => a - b).join("-");
      preferences.set(key, e);
    }
  }
  // The newest entry for each thing decides; when it was taken back, nothing stands, since the
  // person said the earlier one no longer holds either.
  const stands = (e: { id: string }) => !withdrawn.has(e.id);
  return {
    ratings: [...ratings.values()].filter(stands),
    preferences: [...preferences.values()].filter(stands),
  };
}

/** How often a person's preference agreed with the Critic's comparison of the same two versions. */
export interface Agreement {
  agree: number;
  /** Preferences the Critic compared too, with a choice on both sides. */
  total: number;
}

/**
 * Checks preferences against the Critic. The Critic compared each version with the one it was
 * painted from; a preference counts when it is about such a pair, the person chose one, and the
 * Critic called one better (not a tie or a failed comparison).
 */
export function agreement(
  preferences: readonly PreferenceEntry[],
  iterations: readonly Pick<IterationRecord, "index" | "base" | "comparison">[],
): Agreement {
  let agree = 0;
  let total = 0;
  for (const p of preferences) {
    if (p.picked === null) continue;
    const it = iterations.find(
      (i) =>
        p.versions.includes(i.index) && p.versions.includes(baseOf(i)) && i.index !== baseOf(i),
    );
    const verdict = it?.comparison?.verdict;
    if (it === undefined || (verdict !== "better" && verdict !== "worse")) continue;
    total++;
    const criticPick = verdict === "better" ? it.index : baseOf(it);
    if (criticPick === p.picked) agree++;
  }
  return { agree, total };
}

/** Adds what a person thinks of the pages, apart from any run. */
export function appendUiFeedback(runsDir: string, input: unknown, now = new Date()): UiFeedback {
  const v = (input ?? {}) as Record<string, unknown>;
  const { note } = noteOf(v.note);
  if (note === undefined) throw new FeedbackError("意見を書いてください");
  const page = typeof v.page === "string" && v.page.length <= 200 ? { page: v.page } : {};
  const entry = stamp({ note, ...page }, now);
  mkdirSync(runsDir, { recursive: true });
  appendFileSync(join(runsDir, UI_FEEDBACK_FILE), `${JSON.stringify(entry)}\n`);
  return entry;
}
