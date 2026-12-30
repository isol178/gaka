// What the server asks of the process that draws and shrinks pictures (image-child.ts).

/** A picture to write to `out`, made from a file. */
export type ImageJob = { id: number; out: string } & (
  | { kind: "shrink"; png: string; size: number }
  /** A worked example: `hash` is the sha256 of the file the server read, in case it changed since. */
  | { kind: "example"; file: string; hash: string; size?: number }
);

export interface ImageDone {
  id: number;
  /** Why there is no picture. Absent when it was written. */
  error?: string;
}
