// What the local pages need of a session.json. The file holds every version of the painting with the
// lines of its scripts, up to a hundred MB, so it is read once in a child process (kept-child.ts)
// and only these parts are kept.
import type { IterationRecord, SessionRecord } from "../session.ts";

/** The parts of a record the history shows, and what checks a person's preferences. */
export type RunHead = Pick<
  SessionRecord,
  "brief" | "status" | "usage" | "models" | "limits" | "parent" | "finalScore" | "finalIteration"
> & { iterations: Pick<IterationRecord, "index" | "base" | "comparison">[] };

/** A session.json that has the parts the pages read; anything else counts as no record. */
export function asRecord(value: unknown): SessionRecord | null {
  const r = value as Partial<SessionRecord> | null;
  return r !== null && typeof r === "object" && Array.isArray(r.iterations) && r.usage !== undefined
    ? (r as SessionRecord)
    : null;
}

/** The text of a run's head, from what session.json holds. */
export function headJson(value: unknown): string {
  const r = asRecord(value);
  if (r === null) return "null";
  const { brief, status, usage, models, limits, parent, finalScore, finalIteration } = r;
  const iterations = r.iterations.map(({ index, base, comparison }) => ({
    index,
    base,
    comparison,
  }));
  return JSON.stringify({
    ...{ brief, status, usage, models, limits, parent, finalScore, finalIteration },
    iterations,
  });
}

/**
 * The text of a whole record as a page gets it: without `drawn`, the lines the scripts gave. They
 * are nearly all of a large record, and the pages show pictures instead.
 */
export function recordJson(value: unknown): string {
  return JSON.stringify(asRecord(value), (key, v: unknown) =>
    key === "drawn" && Array.isArray(v) ? undefined : v,
  );
}
