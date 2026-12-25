// Notes from a person while a run is going (roadmap item 5): `gaka note` and the watch page append
// to the run's notes.jsonl, and the session reads what is new before each revision.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Progress } from "./progress.ts";
import { canRewind, versionName } from "./rewind.ts";

export const NOTES_FILE = "notes.jsonl";
/** Longest note accepted, in characters. A note goes into the Painter's prompt as it is. */
export const MAX_NOTE_CHARS = 1000;

/** One instruction from a person: what to change, which version to paint from next, or both. */
export interface PersonNote {
  /** Absent only when the note just picks a version. */
  text?: string;
  /** The iteration the next revision starts from; 0 is the starting point of a branched run. */
  base?: number;
  /** When it was written, ISO 8601. */
  at: string;
}

/** Trims a note and checks its length. Throws with a message for the person. */
export function cleanNote(text: unknown): string {
  if (typeof text !== "string") throw new Error("a note must be text");
  const trimmed = text.trim();
  if (trimmed === "") throw new Error("a note must not be empty");
  if (trimmed.length > MAX_NOTE_CHARS) {
    throw new Error(`a note can be at most ${MAX_NOTE_CHARS} characters`);
  }
  return trimmed;
}

/** One short line per append, so readers never see half a note. */
function append(runDir: string, note: PersonNote): PersonNote {
  appendFileSync(join(runDir, NOTES_FILE), `${JSON.stringify(note)}\n`);
  return note;
}

/** Appends a note to a run's inbox. */
export function appendNote(runDir: string, text: unknown, now = new Date()): PersonNote {
  return append(runDir, { text: cleanNote(text), at: now.toISOString() });
}

const isIteration = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;

/**
 * Asks a run to paint its next revision from an earlier version, with an instruction if there is
 * one. Throws with a message for the person when progress.json has no such finished version.
 */
export function appendRewind(
  runDir: string,
  base: unknown,
  text?: unknown,
  now = new Date(),
): PersonNote {
  if (!isIteration(base)) throw new Error("反復の番号は 0 以上の整数で指定してください");
  const file = join(runDir, "progress.json");
  const progress: Partial<Progress> = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Partial<Progress>)
    : {};
  if (!canRewind(progress)) throw new Error("この実行には、もう描き直しがありません");
  const finished = progress.scores?.length ?? 0;
  if (base === 0 ? progress.parent === undefined : base > finished) {
    const names = [
      ...(progress.parent === undefined ? [] : [0]),
      ...Array.from({ length: finished }, (_, i) => i + 1),
    ].map((n) => versionName(n));
    throw new Error(
      `${versionName(base, "はありません")}（選べる版: ${names.join("、") || "まだありません"}）`,
    );
  }
  return append(runDir, {
    ...(text !== undefined ? { text: cleanNote(text) } : {}),
    base,
    at: now.toISOString(),
  });
}

/**
 * Returns a reader for a run's inbox: each call gives the notes added since the last call. Only
 * whole lines count, and a line that is not a valid note is skipped.
 */
export function noteInbox(runDir: string): () => PersonNote[] {
  const file = join(runDir, NOTES_FILE);
  let used = 0;
  return () => {
    if (!existsSync(file)) return [];
    const text = readFileSync(file, "utf8");
    const lines = text.slice(0, text.lastIndexOf("\n") + 1).split("\n");
    lines.pop();
    const fresh = lines.slice(used);
    used = lines.length;
    const notes: PersonNote[] = [];
    for (const line of fresh) {
      try {
        const v = JSON.parse(line) as Partial<PersonNote>;
        if (typeof v.at !== "string") continue;
        if (v.base === undefined) notes.push({ text: cleanNote(v.text), at: v.at });
        else if (isIteration(v.base)) {
          const text = v.text === undefined ? {} : { text: cleanNote(v.text) };
          notes.push({ ...text, base: v.base, at: v.at });
        }
      } catch {
        // A broken line is skipped rather than ending a run that is already being billed.
      }
    }
    return notes;
  };
}
