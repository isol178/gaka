// The messages between gaka serve and the child process that paints a run started from the pages
// (docs/plans/web-ui.md, P3, D2). The server relays the child's questions to the page and the
// page's answers back, each question with its own number (section 6).
import type { Plan } from "../plan.ts";
import type { PlanReviewRound, PlanVerdict } from "../plan-review.ts";
import type { VersionQuestion } from "../rewind.ts";
import type { PaintOptions } from "../run.ts";
import type { LargeChange } from "../session.ts";

/** What a run asks a person while it paints. */
export type PaintQuestion =
  | { kind: "plan"; plan: Plan; round: PlanReviewRound }
  | { kind: "change"; change: LargeChange }
  | { kind: "version"; question: VersionQuestion };

/** The answer to each kind of question. A version of undefined leaves the choice to the run. */
export type PaintAnswer = PlanVerdict | boolean | number | undefined;

export type ToChild =
  | { type: "start"; options: PaintOptions }
  | { type: "answer"; id: number; answer: PaintAnswer }
  /** Stop at the next break between steps (D9). */
  | { type: "stop" };

export type FromChild =
  /** The options could not start a run; nothing was called. */
  | { type: "refused"; message: string }
  | { type: "question"; id: number; question: PaintQuestion }
  /** A line for the person following the run, such as the command a workflow waits for. */
  | { type: "log"; line: string }
  | { type: "ended"; status: string; error?: string; costUsd?: number };
