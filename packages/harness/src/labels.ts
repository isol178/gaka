// Words for people that the terminal, the recap and the watch page share. No runtime imports, so
// the browser bundle stays small.
import type { Comparison } from "./compare.ts";
import type { Aspect, Composition } from "./critique.ts";
import type { Plan } from "./plan.ts";
import type { Progress } from "./progress.ts";
import type { Check, Finding } from "./requirements.ts";

export const COMPARISON_LABEL: Record<Comparison["verdict"], string> = {
  better: "良くなった",
  worse: "悪くなった",
  tie: "引き分け",
  failed: "比較できず",
};

/** Where a run stands, in words for a page. */
export const PHASE_LABEL: Record<Progress["phase"], string> = {
  starting: "準備しています",
  planning: "計画を立てています",
  defining: "指摘を要件にまとめています",
  painting: "描いています",
  critiquing: "Critic が見ています",
  choosing_final: "完成とする版をターミナルで尋ねています",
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

export const CHECK_LABEL: Record<Check["result"], string> = {
  met: "満たした",
  partly: "一部",
  unmet: "満たしていない",
};

export const ASPECT_LABEL: Record<Aspect, string> = {
  focus: "焦点",
  flow: "視線の動き",
  balance: "重さの釣り合い",
  values: "明暗の塊",
  spacing: "余白と間隔",
  depth: "奥行き",
  brief: "お題",
  form: "形",
  color: "色",
  finish: "仕上げ",
  text: "文字",
};

/** A finding in words: the problem first when the Critic named one, then its suggestion. */
export function findingLine(f: Finding): string {
  const aspect = f.aspect === undefined ? "" : `［${ASPECT_LABEL[f.aspect]}］`;
  return `${aspect}${f.problem === undefined ? f.text : `${f.problem}（案: ${f.text}）`}`;
}

/** The order the eye takes in one line. */
export function gazeLine(c: Composition): string {
  const rest = c.rest === undefined ? "" : `（視線が止まる所: ${c.rest}）`;
  return `${c.path.map((p, i) => `${i + 1}. ${p.what}`).join(" → ")}${rest}`;
}

/** What the plan wants the eye to do, one line each; none when the plan does not say. */
export function gazePlanLines({ focus, gaze }: Plan): string[] {
  const percent = (ratio: number) => `${Math.round(ratio * 100)}%`;
  return [
    ...(focus === undefined
      ? []
      : [`狙う焦点: ${focus.what}（左から ${percent(focus.x)}、上から ${percent(focus.y)}）`]),
    ...(gaze === undefined ? [] : [`狙う視線の順: ${gaze.join(" → ")}`]),
  ];
}
