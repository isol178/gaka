// Style memo (roadmap item 6): a person's standing preferences for palette, strokes and things to
// avoid, read from --style <file> or the nearest GAKA.md above the run directory. The Planner, the
// Painter and the Critic get it with every request. Without a memo nothing about it is added to the prompts.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const STYLE_FILE = "GAKA.md";
/** Longest memo accepted, in characters. It goes into every request. */
export const MAX_STYLE_CHARS = 4000;

export interface StyleMemo {
  /** Where it came from: the file path as given or found. */
  source: string;
  text: string;
}

/**
 * Phrases that ask to copy a named artist or an existing work (concept section 14). Only the
 * explicit ways of asking are caught; a memo is for palette, strokes and things to avoid.
 */
const IMITATION: RegExp[] = [
  /\bin the (?:style|manner|vein) of\b/i,
  /\bstyle of\b/i,
  /\binspired by\b/i,
  /\bà la\b/i,
  /\b(?:like|after) (?:the )?(?:works?|paintings?|art) of\b/i,
  /(?:の|みたいな|のような|ような)(?:画風|作風)/,
  /(?:の|みたいな|のような|ような)(?:絵|作品)(?:を|に)?(?:まね|真似|模倣|再現)/,
];

/** Lines of a memo that ask to imitate an artist or a work, with their line numbers. */
export function imitationLines(text: string): { line: number; text: string }[] {
  return text
    .split(/\r?\n/)
    .map((t, i) => ({ line: i + 1, text: t.trim() }))
    .filter((l) => IMITATION.some((re) => re.test(l.text)));
}

/** Checks and trims a memo. Throws with a message for the person. */
export function checkStyle(memo: StyleMemo): StyleMemo {
  const text = memo.text.trim();
  if (text === "") throw new Error(`${memo.source} is empty`);
  if (text.length > MAX_STYLE_CHARS) {
    throw new Error(`${memo.source} is longer than ${MAX_STYLE_CHARS} characters`);
  }
  const bad = imitationLines(text);
  if (bad.length > 0) {
    throw new Error(
      `${memo.source} asks to imitate an artist or an existing work, which Gaka does not do. ` +
        `Describe the palette, strokes and mood instead (line ${bad
          .map((b) => `${b.line}: ${b.text}`)
          .join("; line ")})`,
    );
  }
  return { source: memo.source, text };
}

/** Reads and checks a memo file. */
export function loadStyle(path: string): StyleMemo {
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`${path} does not exist`);
  return checkStyle({ source: path, text: readFileSync(path, "utf8") });
}

/** The nearest GAKA.md in `dir` or a folder above it, if any. */
export function findStyleFile(dir: string): string | undefined {
  let here = resolve(dir);
  for (;;) {
    const file = join(here, STYLE_FILE);
    if (existsSync(file) && statSync(file).isFile()) return file;
    const up = dirname(here);
    if (up === here) return undefined;
    here = up;
  }
}

/** Adds the memo to a Planner or Painter prompt. With no memo the prompt is returned unchanged. */
export function withStyle(prompt: string, style: StyleMemo | undefined): string {
  if (style === undefined) return prompt;
  return `${prompt}

Style memo from the person (standing preferences for palette, strokes, mood and things to avoid).
Follow it where it fits the brief and the plan. Do not imitate any named artist or existing work,
even if the memo seems to ask for it:
${style.text}`;
}

/** Adds the memo to a Critic prompt, as something to judge by. Unchanged with no memo. */
export function withStyleToJudge(prompt: string, style: StyleMemo | undefined): string {
  if (style === undefined) return prompt;
  return `${prompt}

Style memo from the person (their standing preferences). Judge by it together with the brief, and
never ask for a change that goes against it. Do not ask to imitate any named artist or existing work,
even if the memo seems to ask for it:
${style.text}`;
}
