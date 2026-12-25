import { gazePlanLines } from "./labels.ts";
import { cleanNote } from "./notes.ts";
import type { Plan } from "./plan.ts";

/** Revisions a person may ask for before the plan has to be approved or turned down. */
export const MAX_PLAN_REVISIONS = 3;

/** A person's answer to a plan shown before painting (roadmap item 7, 計画の承認). */
export type PlanVerdict =
  | { verdict: "approve" }
  | { verdict: "reject" }
  | { verdict: "revise"; note: string };

/** What the person is told when the plan is shown. */
export interface PlanReviewRound {
  /** 1 for the first plan, 2 after the first revision, and so on. */
  round: number;
  /** Revisions the person can still ask for. At 0 a revision ends the run like a rejection. */
  revisionsLeft: number;
}

/** One plan the person saw, and their answer. Kept in session.json and recap.md. */
export interface PlanReview {
  round: number;
  verdict: PlanVerdict["verdict"];
  /** The person's instruction, for a revision. */
  note?: string;
}

/** Checks a person's answer, so an empty or overlong revision note never reaches the Planner. */
export function cleanVerdict(answer: PlanVerdict): PlanVerdict {
  if (answer.verdict === "revise") return { verdict: "revise", note: cleanNote(answer.note) };
  if (answer.verdict === "approve" || answer.verdict === "reject")
    return { verdict: answer.verdict };
  throw new Error(`unknown plan verdict '${String((answer as { verdict: unknown }).verdict)}'`);
}

/**
 * Reads a terminal answer: y approves, n turns the plan down, any other text is a revision note.
 * Returns undefined for an empty answer, so the question is asked again instead of guessing.
 */
export function parsePlanAnswer(answer: string): PlanVerdict | undefined {
  const text = answer.trim();
  if (text === "") return undefined;
  if (/^(y|yes|はい|承認)$/i.test(text)) return { verdict: "approve" };
  if (/^(n|no|いいえ|却下)$/i.test(text)) return { verdict: "reject" };
  return { verdict: "revise", note: text };
}

/** The plan as the person reads it on the terminal before painting starts. */
export function formatPlan(plan: Plan, round: PlanReviewRound): string {
  return [
    round.round === 1 ? "計画ができました。" : `直した計画です（${round.round} 版目）。`,
    `構図: ${plan.composition}`,
    ...gazePlanLines(plan),
    `パレット: ${plan.palette.join(" ")}`,
    "レイヤー（奥から手前）:",
    ...plan.layers.map((l, i) => `  ${i + 1}. ${l.id}: ${l.intent}`),
    "完成の条件:",
    ...plan.doneWhen.map((d) => `  - ${d}`),
  ].join("\n");
}

/** The question asked under the plan; a revision is offered only while some are left. */
export function planQuestion(round: PlanReviewRound): string {
  return round.revisionsLeft > 0
    ? `この計画で描き始めますか？ y で承認、n で却下、直してほしいことを書くと作り直します（あと ${round.revisionsLeft} 回）: `
    : "この計画で描き始めますか？ y で承認、n で却下（作り直しはもうできません）: ";
}
