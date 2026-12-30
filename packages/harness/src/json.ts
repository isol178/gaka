// How the records of a run are written.

/** Stands for one line of a script until the rest is written: no text of a record has this in it. */
const MARK = "\u0001drawn:";
/** The same in the written text, where JSON escapes the control character. */
const MARKED = /"\\u0001drawn:(\d+)"/g;

/**
 * A record as indented JSON, with each line a script gave (`drawn`) on one line of its own. With a
 * line for every number, which is what indenting does to arrays, they made the files three to four
 * times as large. The value read back is the same.
 */
export function recordText(value: unknown): string {
  const lines: string[] = [];
  const text = JSON.stringify(
    value,
    (key, v: unknown) =>
      key === "drawn" && Array.isArray(v)
        ? v.map((line) => `${MARK}${lines.push(JSON.stringify(line)) - 1}`)
        : v,
    2,
  );
  return `${text.replace(MARKED, (_, i) => lines[Number(i)] ?? "")}\n`;
}
