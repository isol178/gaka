// How the records of a run are written.

/** Stands for one line of a script until the rest is written: no text of a record has this in it. */
const MARK = "\u0001drawn:";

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
  const mark = JSON.stringify(MARK).slice(0, -1).replace("\\", "\\\\");
  return `${text.replace(new RegExp(`${mark}(\\d+)"`, "g"), (_, i) => lines[Number(i)] ?? "")}\n`;
}
