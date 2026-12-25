// Words for people that the terminal, the recap and the watch page share. No runtime imports, so
// the browser bundle stays small.
import type { Aspect, Composition } from "./critique.ts";
import type { Plan } from "./plan.ts";
import type { Check, Finding } from "./requirements.ts";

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
  const rest = c.rest === undefined ? "" : `（止まる所: ${c.rest}）`;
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
