// What the server asks of the process that draws, shrinks and reads for it (kept-child.ts).

/** A file to write to `out`, made from another one. */
export type KeptJob = { id: number; out: string } & (
  | { kind: "shrink"; png: string; size: number }
  /**
   * A worked example: `hash` is the sha256 of the file the server read, in case it changed since.
   * Its painting with the lines of its scripts takes the longest, so it is kept in `lines`, for the
   * other sizes and for a page that draws it itself.
   */
  | { kind: "example"; file: string; hash: string; lines: string; size?: number }
  /** Only that painting; `out` is its `lines`. */
  | { kind: "painting"; file: string; hash: string }
  /** A session.json as the history needs it, or as a page gets the whole of it (run-head.ts). */
  | { kind: "head"; file: string }
  | { kind: "record"; file: string }
);

export interface KeptDone {
  id: number;
  /** Why there is no file. Absent when it was written. */
  error?: string;
}
