// What the atelier and the history pages show, worked out from a run's files (docs/plans/web-ui.md,
// P2). Plain functions with no DOM, so they can be tested without a browser. Runs in the browser:
// only type imports and the label modules, which have no runtime imports.
import type { Painting } from "@gaka/dsl";
import {
  CHECK_LABEL,
  COMPARISON_LABEL,
  findingLine,
  gazeLine,
  gazePlanLines,
  PHASE_LABEL,
} from "../../labels.ts";
import type { Progress } from "../../progress.ts";
import type { IterationRecord, SessionRecord } from "../../session.ts";
import type { CallRecord, Role, RunModels } from "../../usage.ts";
import type { RunDetail, RunSummary } from "../runs.ts";

export const ROLE_NAMES: Record<Role, string> = {
  planner: "Planner",
  painter: "Painter",
  critic: "Critic",
};

/** What each role does, for the diagram. */
export const ROLE_WORK: Record<Role, string> = {
  planner: "計画と要件",
  painter: "描く",
  critic: "見て講評する",
};

/** The role that is working now, from the phase of a run. Undefined when no model is being asked. */
export function activeRole(phase: Progress["phase"] | undefined): Role | undefined {
  if (phase === "planning" || phase === "defining") return "planner";
  if (phase === "painting") return "painter";
  if (phase === "critiquing") return "critic";
  return undefined;
}

/** The phase or status of a run in words; "記録なし" when it is not known. */
export function stateLabel(state: string | null | undefined): string {
  if (state === null || state === undefined) return "記録なし";
  // Not a phase a run writes: the server's word for a run whose process went away part way.
  if (state === "interrupted") return "途中で止まりました";
  return (PHASE_LABEL as Record<string, string>)[state] ?? state;
}

/** One thing a role handed on, as the atelier shows it (D13). */
export interface RoleMessage {
  role: Role;
  /** The iteration it is about; absent for the plan. */
  iteration?: number;
  title: string;
  lines: string[];
}

/** Ids of the layers that differ between two paintings, or all of them without a first one. */
export function changedLayerIds(before: Painting | undefined, after: Painting): string[] {
  if (before === undefined) return after.layers.map((l) => l.id);
  const old = new Map(before.layers.map((l) => [l.id, JSON.stringify(l)]));
  return after.layers.filter((l) => old.get(l.id) !== JSON.stringify(l)).map((l) => l.id);
}

/** The version an iteration was painted from: the one it went back to, or the one before it. */
const baseIndex = (it: IterationRecord) => it.base ?? it.index - 1;

/**
 * What the roles handed on, in the order it happened: the plan, then for each version the
 * requirements, the painting and the critique. Only what the harness checked and kept, so every
 * model gives the same page.
 */
export function roleMessages(
  plan: SessionRecord["plan"],
  iterations: IterationRecord[],
): RoleMessage[] {
  const out: RoleMessage[] = [];
  if (plan !== undefined) {
    out.push({
      role: "planner",
      title: "計画",
      lines: [
        plan.composition,
        ...gazePlanLines(plan),
        `パレット: ${plan.palette.join(", ")}`,
        ...plan.layers.map((l) => `${l.id}: ${l.intent}`),
        ...plan.doneWhen.map((d) => `完成の条件: ${d}`),
      ],
    });
  }
  const byIndex = new Map(iterations.map((it) => [it.index, it]));
  for (const it of iterations) {
    const d = it.definition;
    if (d !== undefined) {
      out.push({
        role: "planner",
        iteration: it.index,
        title: `反復 ${it.index} の要件`,
        lines:
          "failed" in d
            ? ["要件を出せなかったので、Critic の指示をそのまま Painter に渡した"]
            : [
                ...d.requirements.map((r) => `${r.id}: ${r.statement}`),
                ...d.keep.map((k) => `保つ点: ${k}`),
                ...d.triage
                  .filter((t) => t.decision !== "adopt")
                  .map((t) => {
                    const f = d.findings.find((x) => x.id === t.finding);
                    const what = t.decision === "defer" ? "後回し" : "見送り";
                    return `${what}: ${f === undefined ? t.finding : findingLine(f)}`;
                  }),
              ],
      });
    }
    const before = byIndex.get(baseIndex(it))?.painting;
    const changed = changedLayerIds(before, it.painting);
    const notes = (it.notes ?? []).flatMap((n) => (n.text === undefined ? [] : [n.text]));
    out.push({
      role: "painter",
      iteration: it.index,
      title: `反復 ${it.index} を描いた`,
      lines: [
        `描いたレイヤー: ${changed.join(", ") || "なし"}`,
        ...(it.base !== undefined && it.base !== it.index - 1
          ? [`反復 ${it.base} から描き直した`]
          : []),
        ...notes.map((n) => `人の指示: ${n}`),
        ...(it.painterAttempts > 1 ? [`応答のやり直し: ${it.painterAttempts - 1} 回`] : []),
      ],
    });
    const c = it.critique;
    out.push({
      role: "critic",
      iteration: it.index,
      title: `反復 ${it.index} の講評（${c.score} 点）`,
      lines: [
        ...(c.composition !== undefined ? [`見え方: ${gazeLine(c.composition)}`] : []),
        ...(c.checks ?? []).map((k) => `${k.id}: ${CHECK_LABEL[k.result]}（${k.evidence}）`),
        ...(c.done ? ["完成と判断"] : c.fixes.map((f) => `${f.layer}: ${f.instruction}`)),
        ...(it.comparison === undefined
          ? []
          : [
              `前の版との比較: ${COMPARISON_LABEL[it.comparison.verdict]}`,
              ...it.comparison.votes.map((v) => `理由: ${v.reason}`),
            ]),
      ],
    });
  }
  return out;
}

/** What one role used, for the usage table. */
export interface RoleUsage {
  role: Role;
  /** Profile and model name, or null when the run kept none. */
  model: string | null;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** An estimate at the recorded price; null without one. */
  costUsd: number | null;
}

/** The usage of each role that has calls or a model, from the recorded calls. */
export function usageByRole(calls: CallRecord[], models: RunModels | undefined): RoleUsage[] {
  const roles: Role[] = ["planner", "painter", "critic"];
  return roles.flatMap((role) => {
    const mine = calls.filter((c) => c.role === role);
    const m = models?.[role];
    if (mine.length === 0 && m === undefined) return [];
    const inputTokens = mine.reduce((n, c) => n + c.usage.inputTokens, 0);
    const outputTokens = mine.reduce((n, c) => n + c.usage.outputTokens, 0);
    return [
      {
        role,
        model:
          m === undefined ? null : m.model === m.profile ? m.profile : `${m.profile}（${m.model}）`,
        calls: mine.length,
        inputTokens,
        outputTokens,
        costUsd:
          m === undefined
            ? null
            : (inputTokens * m.pricing.inputPerMTok + outputTokens * m.pricing.outputPerMTok) /
              1_000_000,
      },
    ];
  });
}

/** The versions of a run, from its record once it has one, and else from its iteration files. */
export function versionsOf(detail: RunDetail, files: IterationRecord[]): IterationRecord[] {
  const kept = detail.record?.iterations ?? [];
  return kept.length >= files.length ? kept : files;
}

/** The calls and models of a run: the record's once it ended, and else those so far. */
export function callsOf(detail: RunDetail): { calls: CallRecord[]; models: RunModels | undefined } {
  const record = detail.summary.running ? null : detail.record;
  return {
    calls: record?.calls ?? detail.progress?.calls ?? [],
    models: record?.models ?? detail.progress?.models,
  };
}

export interface RunFilter {
  /** Words in the brief. */
  text: string;
  /** A profile id any role used; "" for all. */
  model: string;
  /** A state; "" for all. */
  state: string;
}

/** The profile ids the runs used, each once, sorted. */
export function modelsIn(runs: RunSummary[]): string[] {
  const ids = runs.flatMap((r) => (r.models === null ? [] : Object.values(r.models)));
  return [...new Set(ids)].sort();
}

export function filterRuns(runs: RunSummary[], f: RunFilter): RunSummary[] {
  const words = f.text.trim().toLowerCase();
  return runs.filter(
    (r) =>
      (words === "" || (r.brief ?? "").toLowerCase().includes(words)) &&
      (f.model === "" || (r.models !== null && Object.values(r.models).includes(f.model))) &&
      (f.state === "" || r.state === f.state),
  );
}

/** A spend in USD as the pages show it: an estimate, or "記録なし". */
export function usd(value: number | null | undefined): string {
  return value === null || value === undefined ? "記録なし" : `$${value.toFixed(4)}`;
}

/** The folder name at the end of a run's path, as a parent reference keeps it. */
function folderOf(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) ?? ""
  );
}

/** The run a run branched from and those that branched from it, by name, from the history. */
export function lineageOf(
  name: string,
  runs: RunSummary[],
): { parent: string | null; children: string[] } {
  const self = runs.find((r) => r.name === name);
  const from =
    self?.parent === null || self?.parent === undefined ? null : folderOf(self.parent.run);
  return {
    parent: runs.some((r) => r.name === from) ? from : null,
    children: runs
      .filter((r) => r.parent !== null && folderOf(r.parent.run) === name)
      .map((r) => r.name),
  };
}
