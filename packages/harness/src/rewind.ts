// Going back to an earlier version during a run. Every finished version stays available by its
// iteration number, and a revision starts from one of them (its base). The harness never goes back
// on its own: a person picks the version, on the terminal, with `gaka note --base N` or on the
// watch page (ADR 0005). Picking a version removes nothing, and iteration numbers only go up.
import type { Painting } from "@gaka/dsl";
import type { Critique } from "./critique.ts";
import type { ImageInput } from "./model/types.ts";
import type { PersonNote } from "./notes.ts";
import type { Progress } from "./progress.ts";
import type { Finding, Unsettled } from "./requirements.ts";

/** A finished version, with everything a revision that starts from it needs. */
export interface Version {
  /** Its iteration number; 0 is the starting point of a branched run (gaka paint --from). */
  index: number;
  painting: Painting;
  png: Buffer;
  pixelHash: string;
  /** The version as the Critic saw it, for the comparison. */
  view?: ImageInput | undefined;
  /** Its fixes guide the next revision. Absent only for a starting point without one. */
  critique?: Critique | undefined;
  /** A starting point's instruction (gaka paint --note), used instead of the Critic's fixes. */
  note?: string | undefined;
  /**
   * What a person had asked for on the way to this version. A revision is judged by these and its
   * own notes, not by requests that only led to versions it does not build on.
   */
  requests: string[];
  /** Numeric observations, and the layers that changed, for the Planner. */
  metrics?: Record<string, unknown> | undefined;
  changed?: string[] | undefined;
  /** The findings about this version. */
  findings: Finding[];
  /** What a person asked for when this version was painted. */
  asked: Finding[];
  /** What it leaves to later rounds. */
  unsettled: Unsettled;
}

/** The Critic's fixes a revision of this version carries out. */
export function fixesOf(version: Version): Critique["fixes"] {
  return version.note === undefined ? (version.critique?.fixes ?? []) : [];
}

/** The version an iteration was painted from: the one before it unless someone picked another. */
export function baseOf(it: { index: number; base?: number }): number {
  return it.base ?? it.index - 1;
}

/** Whether an iteration was painted from a version other than the one before it. */
export function isRewound(it: { index: number; base?: number }): boolean {
  return baseOf(it) !== it.index - 1;
}

/** The last version asked for in these notes, and the last number asked for that does not exist. */
export function pickedBase(
  notes: PersonNote[],
  exists: (index: number) => boolean,
): { base?: number; missing?: number } {
  const asked = notes.flatMap((n) => (n.base === undefined ? [] : [n.base]));
  const base = asked.filter(exists).at(-1);
  const missing = asked.filter((n) => !exists(n)).at(-1);
  return {
    ...(base !== undefined ? { base } : {}),
    ...(missing !== undefined ? { missing } : {}),
  };
}

/** Phases of progress.json during which a run still reads notes. */
const RUNNING = new Set<Progress["phase"]>([
  "starting",
  "planning",
  "defining",
  "painting",
  "critiquing",
]);

export function isRunning(phase: Progress["phase"] | undefined): boolean {
  return phase !== undefined && RUNNING.has(phase);
}

/** Whether another revision may still come, so picking a version for it makes sense. */
export function canRewind(p: Partial<Progress>): boolean {
  return (
    isRunning(p.phase) &&
    !(p.iteration !== undefined && p.iteration >= (p.maxIterations ?? Infinity))
  );
}

/** What a person is asked when a revision came out worse than the version it was painted from. */
export interface VersionQuestion {
  /** Which version to paint from next, or which one is the finished painting. */
  purpose: "revise" | "final";
  /** The version that came out worse. */
  iteration: number;
  /** The version it was painted from and compared with. */
  base: number;
  /** Why the Critic found it worse. */
  reasons: string[];
  /** Every version that can be picked, oldest first. */
  versions: { index: number; score?: number }[];
  /** Set when the choice can be left to the Planner. */
  planner?: boolean;
}

/** A version's name for a person, with the words that follow it spaced as in the other messages. */
export function versionName(index: number, then = ""): string {
  if (index === 0) return `出発点${then}`;
  return then === "" ? `反復 ${index}` : `反復 ${index} ${then}`;
}

/** The question as the person reads it on the terminal. */
export function formatVersionQuestion(q: VersionQuestion): string {
  const list = q.versions
    .map(
      (v) =>
        `  ${v.index}: ${versionName(v.index)}${v.score === undefined ? "" : `（${v.score} 点）`}`,
    )
    .join("\n");
  const ask =
    q.purpose === "revise"
      ? `次はどの版から描き直しますか？ Enter で${versionName(q.iteration, "のまま続ける")}、b で${versionName(q.base, "に戻す")}${q.planner ? "、p で Planner に任せる" : ""}、番号でほかの版を選ぶ: `
      : `どの版を完成としますか？ Enter で${versionName(q.iteration)}、b で${versionName(q.base)}、番号でほかの版を選ぶ: `;
  return [
    `${versionName(q.iteration, "は、")}${versionName(q.base, "より悪くなったと Critic が判断しました。")}`,
    ...q.reasons.map((r) => `  - ${r}`),
    "選べる版:",
    list,
    ask,
  ].join("\n");
}

/** Reads the answer. Undefined when it names no version, so the question is asked again. */
export function parseVersionAnswer(
  answer: string,
  q: VersionQuestion,
): number | "planner" | undefined {
  const text = answer.trim();
  if (q.planner && /^p$/i.test(text)) return "planner";
  if (text === "") return q.iteration;
  if (/^b$/i.test(text)) return q.base;
  if (!/^\d+$/.test(text)) return undefined;
  return q.versions.find((v) => v.index === Number(text))?.index;
}
