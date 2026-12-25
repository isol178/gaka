// Progress while a session runs (roadmap item 2): a line per step for the terminal, and
// latest.png + progress.json in the run directory for anything that wants to watch the painting.
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Painting } from "@gaka/dsl";
import { COMPARISON_LABEL, type Comparison } from "./compare.ts";
import { iterationImage } from "./recap.ts";
import type { SessionEvent, SessionStatus } from "./session.ts";

export type ProgressPhase = "starting" | "planning" | "painting" | "critiquing" | SessionStatus;

/** The contents of progress.json. Rewritten on every event; a watcher polls it. */
export interface Progress {
  brief: string;
  phase: ProgressPhase;
  /** The iteration being worked on, or the last one finished once the session has ended. 0 before painting. */
  iteration: number;
  maxIterations: number;
  /** Critic scores of the finished iterations, in order. */
  scores: number[];
  /** For each finished iteration, how it compares with the version before it; null if not compared. Absent until one is. */
  comparisons?: (Comparison["verdict"] | null)[];
  /** Layers the newest render changed. */
  changed: string[];
  /** Image of the newest finished iteration, relative to the run directory. */
  lastIterationImage?: string;
  /** Set once the session ended with an error. */
  error?: string;
  /** Notes from a person that have gone to the Painter, with the iteration that used them. */
  notesUsed?: { iteration: number; text: string; at: string }[];
}

/** The contents of latest.json: the newest render's DSL, so a page can replay it op by op. */
export interface LatestRender {
  iteration: number;
  /** Layers this render changed; a brush replay draws only these. */
  changed: string[];
  painting: Painting;
  /** True while a streaming Painter is still sending this render; the painting will grow. */
  partial?: true;
}

/** Replaces a file in one step, so a watcher never reads half of it. */
function writeAtomic(path: string, data: string | Buffer): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/**
 * Returns a session listener that keeps outDir/progress.json and outDir/latest.png current.
 * latest.png (and latest.json, its DSL) is the newest render, written as soon as the Painter's
 * reply is drawn, before the Critic has looked at it, so a watcher sees each step as early as
 * possible.
 */
export function progressWriter(outDir: string): (event: SessionEvent) => void {
  const state: Progress = {
    brief: "",
    phase: "starting",
    iteration: 0,
    maxIterations: 0,
    scores: [],
    changed: [],
  };
  const save = () =>
    writeAtomic(join(outDir, "progress.json"), `${JSON.stringify(state, null, 2)}\n`);
  return (event) => {
    switch (event.type) {
      case "start":
        state.brief = event.brief;
        state.maxIterations = event.maxIterations;
        break;
      case "planning":
        state.phase = "planning";
        break;
      case "planned":
      case "plan_review":
        break;
      case "painting":
        state.phase = "painting";
        state.iteration = event.iteration;
        break;
      case "stroke":
        state.changed = event.changed;
        writeAtomic(
          join(outDir, "latest.json"),
          `${JSON.stringify({ iteration: event.iteration, changed: event.changed, painting: event.painting, partial: true } satisfies LatestRender)}\n`,
        );
        break;
      case "painted":
        state.phase = "critiquing";
        state.changed = event.changed;
        writeAtomic(join(outDir, "latest.png"), event.png);
        writeAtomic(
          join(outDir, "latest.json"),
          `${JSON.stringify({ iteration: event.iteration, changed: event.changed, painting: event.painting } satisfies LatestRender)}\n`,
        );
        break;
      case "notes":
        state.notesUsed = [
          ...(state.notesUsed ?? []),
          ...event.notes.map((n) => ({ iteration: event.iteration, ...n })),
        ];
        break;
      case "iteration":
        state.scores = [...state.scores, event.iteration.critique.score];
        if (state.comparisons !== undefined || event.iteration.comparison !== undefined) {
          const earlier = state.comparisons ?? state.scores.slice(1).map(() => null);
          state.comparisons = [...earlier, event.iteration.comparison?.verdict ?? null];
        }
        state.lastIterationImage = iterationImage(event.iteration.index);
        break;
      case "end":
        state.phase = event.record.status;
        state.iteration = event.record.iterations.length;
        if (event.error !== undefined) state.error = event.error;
        break;
    }
    save();
  };
}

function shorten(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

const END_LABEL: Record<SessionStatus, string> = {
  done: "完成",
  max_iterations: "反復の上限で終了",
  target_score: "目標点に届いて終了",
  budget: "予算に達する前に終了",
  declined: "構図の大きな変更を見送って終了",
  plan_rejected: "計画を却下して終了",
  invalid_output: "規定を満たす出力が得られず終了",
  refused: "モデルが応答を拒否して終了",
  error: "エラーで中断",
};

/**
 * Formats one terminal line for an event, or undefined when the event needs none. gaka paint
 * prints these to stderr, so stdout keeps only the final JSON.
 */
export function formatProgressLine(event: SessionEvent, maxIterations: number): string | undefined {
  const step = (i: number) => `反復 ${i}/${maxIterations}`;
  switch (event.type) {
    case "start":
      return event.parent === undefined
        ? undefined
        : `${event.parent.run} の反復 ${event.parent.iteration} から描き直します${
            event.parent.note === undefined ? "" : `（指示: ${event.parent.note}）`
          }`;
    case "stroke":
    case "painted":
      return undefined;
    case "planning":
      return "計画を立てています…";
    case "planned":
      return `計画: ${event.plan.layers.map((l) => l.id).join(", ")}`;
    case "plan_review": {
      const r = event.review;
      if (r.verdict === "approve") return "計画を承認しました。描き始めます";
      if (r.verdict === "reject") return "計画を却下しました";
      return shorten(`計画の修正を頼みました: ${r.note ?? ""}`, 120);
    }
    case "painting":
      return `${step(event.iteration)}: 描いています…`;
    case "iteration": {
      const c = event.iteration.critique;
      const vs = event.iteration.comparison;
      const compared =
        vs === undefined ? "" : `（前の版との比較: ${COMPARISON_LABEL[vs.verdict]}）`;
      const next = c.done
        ? "完成"
        : c.fixes.map((f) => `${f.layer}: ${f.instruction}`).join(" / ") || "—";
      return shorten(
        `${step(event.iteration.index)}: ${c.score} 点${compared} / 描いた: ${event.changed.join(", ") || "なし"} / 次: ${next}`,
        120,
      );
    }
    case "notes":
      return shorten(
        `${step(event.iteration)}: 指示を受けました: ${event.notes.map((n) => n.text).join(" / ")}`,
        120,
      );
    case "decision": {
      const d = event.decision;
      const what = d.approved ? (d.by === "auto" ? "自動で続行" : "続行") : "見送り";
      return shorten(`反復 ${d.iteration} の前: ${d.reasons.join("、")} → ${what}`, 120);
    }
    case "end": {
      const r = event.record;
      const score = r.finalScore === undefined ? "" : `、${r.finalScore} 点`;
      const error = event.error === undefined ? "" : `: ${shorten(event.error, 80)}`;
      return `${END_LABEL[r.status]}（${r.iterations.length} 反復${score}）${error}`;
    }
  }
}
