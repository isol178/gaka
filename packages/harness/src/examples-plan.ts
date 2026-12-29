// What the examples page needs without Node (docs/plans/web-ui.md, P4): runs in the browser too.

/** The kinds of subject the examples cover, so a person sees what Gaka can paint. */
export const EXAMPLE_CATEGORIES = {
  landscape: "風景",
  "still-life": "静物",
  animal: "動物",
  night: "夜景",
  poster: "文字を含むポスター",
  pattern: "模様",
} as const;
export type ExampleCategory = keyof typeof EXAMPLE_CATEGORIES;

/** Profile ids per role. */
export interface ExampleModels {
  planner?: string;
  painter: string;
  critic: string;
}

/** Quotes a value for a POSIX shell. */
function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:=-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The command that paints a brief like an example, for a person to run: the pages do not start a
 * run yet (P3), and choosing an example never does by itself.
 */
export function paintCommand(
  brief: string,
  canvas: { width: number; height: number },
  models: ExampleModels,
): string {
  const args = [
    "pnpm",
    "gaka",
    "paint",
    "--brief",
    brief,
    "--width",
    String(canvas.width),
    "--height",
    String(canvas.height),
    ...(models.planner !== undefined ? ["--planner", models.planner] : ["--no-planner"]),
    "--painter",
    models.painter,
    "--critic",
    models.critic,
  ];
  return args.map(shellQuote).join(" ");
}
