// Progress while a session runs (roadmap item 2): a line per step for the terminal, and
// latest.png + progress.json in the run directory for anything that wants to watch the painting.
import { randomUUID } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Painting } from "@gaka/dsl";
import { COMPARISON_LABEL, type Comparison } from "./compare.ts";
import type { Composition } from "./critique.ts";
import type { PersonNote } from "./notes.ts";
import type { Plan } from "./plan.ts";
import { iterationImage } from "./recap.ts";
import type { Check, Definition } from "./requirements.ts";
import { isRewound, versionName } from "./rewind.ts";
import type { ParentRef, SessionEvent, SessionStatus } from "./session.ts";
import { type CallRecord, hasUnmetered, type RunModels } from "./usage.ts";

export type ProgressPhase =
  | "starting"
  | "planning"
  | "defining"
  | "painting"
  | "critiquing"
  | "choosing_final"
  | SessionStatus;

/** The contents of progress.json. Rewritten on every event; a watcher polls it. */
export interface Progress {
  /** Different for every run, also in a reused folder, so a page can tell two runs apart. */
  runId: string;
  brief: string;
  phase: ProgressPhase;
  /** When that phase began, or the same one for another iteration (ISO 8601). Absent in older progress. */
  phaseSince?: string;
  /** The iteration being worked on, or the last one finished once the session has ended. 0 before painting. */
  iteration: number;
  maxIterations: number;
  /** Critic scores of the finished iterations, in order. */
  scores: number[];
  /** For each finished iteration, how it compares with the version it was painted from; null if not compared. Absent until one is. */
  comparisons?: (Comparison["verdict"] | null)[];
  /** For each finished iteration, the version it went back to; null for the one before it. Absent until one goes back. */
  bases?: (number | null)[];
  /** Set when the run branched from an earlier run, so version 0 exists. */
  parent?: ParentRef;
  /** The version a person picked as finished, when they were asked. */
  finalIteration?: number;
  /** Layers the newest render changed. */
  changed: string[];
  /** Image of the newest finished iteration, relative to the run directory. */
  lastIterationImage?: string;
  /** The Planner's plan, once it has one, so a page can show it before the session ends. */
  plan?: Plan;
  /** The newest requirements the Planner set, and how they went once the Critic has checked them. */
  requirements?: { iteration: number; checks?: Check[] } & Pick<
    Definition,
    "findings" | "needs" | "requirements" | "keep" | "triage"
  >;
  /** How the newest finished iteration reads, as its Critic estimated. */
  composition?: { iteration: number } & Composition;
  /** Set once the session ended with an error. */
  error?: string;
  /** Notes from a person that have gone to the Painter, with the iteration that used them. */
  notesUsed?: ({ iteration: number } & PersonNote)[];
  /** The model of each role and its price. Absent in progress written before it was kept. */
  models?: RunModels;
  /** Every reply so far, in the order it came back. Updated as each call ends. */
  calls?: CallRecord[];
  /**
   * The spend so far in USD at the prices in `models`. An estimate of what was recorded: a call
   * that failed has no usage to count.
   */
  spentUsd?: number;
  /** The spending limit, when there is one. */
  budgetUsd?: number;
  /**
   * The process that writes this file, so a page can tell a run that was stopped part way (Ctrl+C,
   * a crash) from one that still goes. Absent in progress written before it was kept.
   */
  pid?: number;
}

/** The contents of latest.json: the newest render's DSL, so a page can replay it op by op. */
export interface LatestRender {
  /** The run it is of, as in progress.json: a reused folder keeps an earlier run's. Absent in older ones. */
  runId?: string;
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
    runId: randomUUID(),
    brief: "",
    phase: "starting",
    iteration: 0,
    maxIterations: 0,
    scores: [],
    changed: [],
    pid: process.pid,
  };
  let phase = "";
  const save = () => {
    const now = `${state.phase} ${state.iteration}`;
    if (now !== phase) state.phaseSince = new Date().toISOString();
    phase = now;
    writeAtomic(join(outDir, "progress.json"), `${JSON.stringify(state, null, 2)}\n`);
  };
  const { runId } = state;
  return (event) => {
    switch (event.type) {
      case "start":
        state.brief = event.brief;
        state.maxIterations = event.maxIterations;
        if (event.parent !== undefined) state.parent = event.parent;
        state.models = event.models;
        if (event.budgetUsd !== undefined) state.budgetUsd = event.budgetUsd;
        state.calls = [];
        if (!hasUnmetered(event.models)) state.spentUsd = 0;
        break;
      case "usage":
        state.calls = [...(state.calls ?? []), event.call];
        if (!hasUnmetered(state.models)) state.spentUsd = Number(event.spentUsd.toFixed(6));
        break;
      case "planning":
        state.phase = "planning";
        break;
      case "defining":
        state.phase = "defining";
        break;
      case "defined":
        if ("failed" in event.definition) delete state.requirements;
        else {
          const { findings, needs, requirements, keep, triage } = event.definition;
          const { iteration } = event;
          state.requirements = { iteration, findings, needs, requirements, keep, triage };
        }
        break;
      case "planned":
        state.plan = event.plan;
        break;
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
          `${JSON.stringify({ runId, iteration: event.iteration, changed: event.changed, painting: event.painting, partial: true } satisfies LatestRender)}\n`,
        );
        break;
      case "painted":
        state.phase = "critiquing";
        state.changed = event.changed;
        writeAtomic(join(outDir, "latest.png"), event.png);
        writeAtomic(
          join(outDir, "latest.json"),
          `${JSON.stringify({ runId, iteration: event.iteration, changed: event.changed, painting: event.painting } satisfies LatestRender)}\n`,
        );
        break;
      case "notes":
        state.notesUsed = [
          ...(state.notesUsed ?? []),
          ...event.notes.map((n) => ({ iteration: event.iteration, ...n })),
        ];
        break;
      case "iteration":
        if (
          state.requirements?.iteration === event.iteration.index &&
          event.iteration.critique.checks !== undefined
        )
          state.requirements.checks = event.iteration.critique.checks;
        if (event.iteration.critique.composition === undefined) delete state.composition;
        else
          state.composition = {
            iteration: event.iteration.index,
            ...event.iteration.critique.composition,
          };
        state.scores = [...state.scores, event.iteration.critique.score];
        if (state.comparisons !== undefined || event.iteration.comparison !== undefined) {
          const earlier = state.comparisons ?? state.scores.slice(1).map(() => null);
          state.comparisons = [...earlier, event.iteration.comparison?.verdict ?? null];
        }
        if (state.bases !== undefined || isRewound(event.iteration)) {
          const earlier = state.bases ?? state.scores.slice(1).map(() => null);
          state.bases = [
            ...earlier,
            isRewound(event.iteration) ? (event.iteration.base ?? null) : null,
          ];
        }
        state.lastIterationImage = iterationImage(event.iteration.index);
        break;
      case "choosing_final":
        state.phase = "choosing_final";
        break;
      case "end":
        state.phase = event.record.status;
        state.iteration = event.record.iterations.length;
        if (event.record.finalIteration !== undefined)
          state.finalIteration = event.record.finalIteration;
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
  target_score: "目標点に到達して終了",
  budget: "予算に達する前に終了",
  declined: "構図の大きな変更を見送って終了",
  plan_rejected: "計画を却下して終了",
  stopped: "途中で止めて終了",
  invalid_output: "有効な出力が得られず終了",
  refused: "モデルが応答を拒否して終了",
  error: "エラーで中断",
};

/** What an iteration's comparison is called, naming the version when it is not the one before. */
function comparisonName(it: { index: number; base?: number }): string {
  return isRewound(it) && it.base !== undefined
    ? versionName(it.base, "との比較")
    : "前の版との比較";
}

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
    case "choosing_final":
    case "usage":
      return undefined;
    case "planning":
      return "計画を立てています…";
    case "defining":
      return `反復 ${event.iteration} の前: 指摘を要件にまとめています…`;
    case "defined": {
      const d = event.definition;
      const before = `反復 ${event.iteration} の前: `;
      if ("failed" in d)
        return `${before}Planner の要件を使えないので、Critic の指示をそのまま渡します`;
      const later = d.triage.filter((t) => t.decision === "defer").length;
      const dropped = d.triage.filter((t) => t.decision === "reject").length;
      const rest = [
        ...(later > 0 ? [`後回し ${later} 件`] : []),
        ...(dropped > 0 ? [`見送り ${dropped} 件`] : []),
      ];
      return shorten(
        `${before}要件 ${d.requirements.map((r) => `${r.id} ${r.statement}`).join(" / ")}${rest.length > 0 ? `（${rest.join("、")}）` : ""}`,
        200,
      );
    }
    case "planned":
      return `計画: ${event.plan.layers.map((l) => l.id).join(", ")}`;
    case "plan_review": {
      const r = event.review;
      if (r.verdict === "approve") return "計画を承認しました。描き始めます";
      if (r.verdict === "reject") return "計画を却下しました";
      return shorten(`計画の修正を依頼しました: ${r.note ?? ""}`, 120);
    }
    case "painting":
      return `${step(event.iteration)}: 描いています…`;
    case "iteration": {
      const c = event.iteration.critique;
      const vs = event.iteration.comparison;
      const compared =
        vs === undefined
          ? ""
          : `（${comparisonName(event.iteration)}: ${COMPARISON_LABEL[vs.verdict]}）`;
      const next = c.done
        ? "完成"
        : c.fixes.map((f) => `${f.layer}: ${f.instruction}`).join(" / ") || "—";
      return shorten(
        `${step(event.iteration.index)}: ${c.score} 点${compared} / 描いた: ${event.changed.join(", ") || "なし"} / 次: ${next}`,
        120,
      );
    }
    case "notes": {
      const texts = event.notes.flatMap((n) => (n.text === undefined ? [] : [n.text]));
      if (texts.length === 0) return undefined;
      return shorten(`${step(event.iteration)}: 指示を受けました: ${texts.join(" / ")}`, 120);
    }
    case "base":
      return event.base === event.iteration - 1
        ? undefined
        : `${step(event.iteration)}: ${versionName(event.base, "に戻して描き直します")}${event.by === "planner" ? "（Planner が選択）" : ""}`;
    case "base_missing":
      return `${step(event.iteration)}: ${versionName(event.base, "はないので、その指定は使いません")}`;
    case "decision": {
      const d = event.decision;
      const what = d.approved ? (d.by === "auto" ? "自動で続行" : "続行") : "見送り";
      return shorten(`反復 ${d.iteration} の前: ${d.reasons.join("、")} → ${what}`, 120);
    }
    case "end": {
      const r = event.record;
      const score = r.finalScore === undefined ? "" : `、${r.finalScore} 点`;
      const error = event.error === undefined ? "" : `: ${shorten(event.error, 80)}`;
      const final =
        r.finalIteration === undefined ? "" : `、完成とした版: ${versionName(r.finalIteration)}`;
      return `${END_LABEL[r.status]}（${r.iterations.length} 反復${score}${final}）${error}`;
    }
  }
}
