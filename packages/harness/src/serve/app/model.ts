// What the atelier and the history pages show, worked out from a run's files (docs/plans/web-ui.md,
// P2). Plain functions with no DOM, so they can be tested without a browser. Runs in the browser:
// only type imports, the label modules and rewind.ts, which have no runtime imports.
import type { Painting } from "@gaka/dsl";
import type { Composition } from "../../critique.ts";
import type { Agreement, PreferenceEntry } from "../../feedback.ts";
import {
  CHECK_LABEL,
  COMPARISON_LABEL,
  findingLine,
  gazeLine,
  gazePlanLines,
  PHASE_LABEL,
} from "../../labels.ts";
import type { PersonNote } from "../../notes.ts";
import type { Progress } from "../../progress.ts";
import type { Definition } from "../../requirements.ts";
import { baseOf, isRewound, versionName } from "../../rewind.ts";
import type { IterationRecord, SessionRecord } from "../../session.ts";
import type { CallRecord, Role, RunModels } from "../../usage.ts";
import type { OnCanvas } from "../live-painter.ts";
import type { ProfileChoice } from "../paint-runs.ts";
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

/** Who is at work on what, for the line beside the picture that is being painted. */
export function workText({ phase, iteration }: Progress): string {
  const role = activeRole(phase);
  const what = {
    planning: "計画を立てています",
    defining: `反復 ${iteration + 1} の要件をまとめています`,
    painting: `反復 ${iteration} を描いています`,
    critiquing: `反復 ${iteration} を見ています`,
  }[phase as string];
  return role === undefined || what === undefined
    ? stateLabel(phase)
    : `${ROLE_NAMES[role]} が${what}`;
}

/** A time that has passed, in minutes and seconds. */
export function sinceText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  return [
    ...(h > 0 ? [`${h}時間`] : []),
    ...(h > 0 || m > 0 ? [`${m}分`] : []),
    `${s % 60}秒`,
  ].join("");
}

/** Which stroke is on the canvas, and how far that is. */
export function strokeText({ iteration, painted, of, stroke, moving }: OnCanvas): string {
  const at = `反復 ${iteration}`;
  if (of === 0) return at;
  if (!moving) return `${at}・${painted}/${of} 筆`;
  const what =
    stroke === undefined
      ? "下地"
      : stroke.op === undefined
        ? `${stroke.layer}（変更なし）`
        : `${stroke.layer} の ${stroke.op + 1} 筆目`;
  return `${at}・${what}（${painted}/${of} 筆）`;
}

/** A point of a picture, in parts of its width and height. */
export type Point = Composition["path"][number];

/** How a version reads, as its Critic estimated: from its record, or while it goes from its progress. */
export function compositionOf(
  iteration: number | undefined,
  versions: IterationRecord[],
  progress: Progress | null,
): Composition | undefined {
  if (iteration === undefined) return undefined;
  const kept = versions.find((it) => it.index === iteration)?.critique.composition;
  return (
    kept ?? (progress?.composition?.iteration === iteration ? progress.composition : undefined)
  );
}

/** What a person asked of the run, and which iteration used it: those used first, then the rest. */
export function noteLines(used: NonNullable<Progress["notesUsed"]>, sent: PersonNote[]): string[] {
  const same = (a: PersonNote, b: PersonNote) =>
    a.at === b.at && a.text === b.text && a.base === b.base;
  const label = (n: PersonNote) =>
    [
      ...(n.base === undefined ? [] : [versionName(n.base, "から描き直す")]),
      ...(n.text === undefined ? [] : [n.text]),
    ].join(": ");
  return [
    ...used.map((n) => `${label(n)}（反復 ${n.iteration} で使いました）`),
    ...sent
      .filter((n) => !used.some((u) => same(u, n)))
      .map((n) => `${label(n)}（次の描き直しで使います）`),
  ];
}

/** One thing a role handed on, as the atelier shows it (D13). */
export interface RoleMessage {
  role: Role;
  /** The iteration it is about; absent for the plan. */
  iteration?: number;
  title: string;
  lines: string[];
}

/**
 * Ids of the layers that differ between two paintings, or all of them without a first one. The lines
 * a script gave do not count: its code decides them, and a run's record comes without them.
 */
export function changedLayerIds(before: Painting | undefined, after: Painting): string[] {
  if (before === undefined) return after.layers.map((l) => l.id);
  const written = (l: Painting["layers"][number]) =>
    JSON.stringify(l, (key, v: unknown) => (key === "drawn" ? undefined : v));
  const old = new Map(before.layers.map((l) => [l.id, written(l)]));
  return after.layers.filter((l) => old.get(l.id) !== written(l)).map((l) => l.id);
}

/** The version an iteration was painted from: the one it went back to, or the one before it. */
const baseIndex = (it: IterationRecord) => it.base ?? it.index - 1;

/** Requirements the Planner set for a version still being painted, from progress.json. */
export type PendingRequirements = NonNullable<Progress["requirements"]>;

export interface MessageSources {
  /**
   * The painting of version 0, which a branched run starts from: the earlier run's version. Null
   * when the run branched but that painting cannot be read; absent when the run did not branch,
   * so version 0 is the empty canvas.
   */
  origin?: Painting | null;
  /** The requirements of the version being painted, shown until its iteration file is there. */
  pending?: PendingRequirements;
}

function requirementLines(
  d: Pick<Definition, "findings" | "needs" | "requirements" | "keep" | "triage">,
) {
  const found = (id: string) => {
    const f = d.findings.find((x) => x.id === id);
    return f === undefined ? id : findingLine(f);
  };
  return [
    // Each need with the findings it comes from, then what must hold to meet it.
    ...d.needs.flatMap((n) => [
      `要求: ${n.need}${n.from.length === 0 ? "" : `（指摘: ${n.from.map(found).join(" / ")}）`}`,
      ...d.requirements.filter((r) => r.need === n.id).map((r) => `${r.id}: ${r.statement}`),
    ]),
    ...d.keep.map((k) => `保つ点: ${k}`),
    ...d.triage
      .filter((t) => t.decision !== "adopt")
      .map((t) => {
        const what = t.decision === "defer" ? "後回し" : "見送り";
        return `${what}: ${found(t.finding)}${t.reason === undefined ? "" : `（${t.reason}）`}`;
      }),
  ];
}

/**
 * What the roles handed on, in the order it happened: the plan, then for each version the
 * requirements, the painting and the critique. Only what the harness checked and kept, so every
 * model gives the same page.
 */
export function roleMessages(
  plan: SessionRecord["plan"],
  iterations: IterationRecord[],
  sources: MessageSources = {},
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
            : requirementLines(d),
      });
    }
    const base = baseIndex(it);
    // Version 0 of a branched run is the earlier run's painting, which this run's files lack.
    const before =
      base === 0 && sources.origin !== undefined ? sources.origin : byIndex.get(base)?.painting;
    const drawn =
      before === null
        ? "描いたレイヤー: 分岐元との差は不明"
        : `描いたレイヤー: ${changedLayerIds(before, it.painting).join(", ") || "なし"}`;
    const notes = (it.notes ?? []).flatMap((n) => (n.text === undefined ? [] : [n.text]));
    out.push({
      role: "painter",
      iteration: it.index,
      title: `反復 ${it.index} を描いた`,
      lines: [
        drawn,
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
              `${isRewound(it) ? versionName(baseIndex(it), "との比較") : "前の版との比較"}: ${COMPARISON_LABEL[it.comparison.verdict]}`,
              ...it.comparison.votes.map((v) => `理由: ${v.reason}`),
            ]),
      ],
    });
  }
  const p = sources.pending;
  if (p !== undefined && !byIndex.has(p.iteration)) {
    out.push({
      role: "planner",
      iteration: p.iteration,
      title: `反復 ${p.iteration} の要件`,
      lines: requirementLines(p),
    });
  }
  return out;
}

/** What one role used, for the usage table. */
export interface RoleUsage {
  role: Role;
  /** Profile and model name, or null when the run kept none. */
  model: string | null;
  /** Null for a run that kept only the totals of each role. */
  calls: number | null;
  /** Null for a model whose token counts never came back. */
  inputTokens: number | null;
  outputTokens: number | null;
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
        inputTokens: m?.unmetered ? null : inputTokens,
        outputTokens: m?.unmetered ? null : outputTokens,
        costUsd:
          m === undefined || m.unmetered
            ? null
            : (inputTokens * m.pricing.inputPerMTok + outputTokens * m.pricing.outputPerMTok) /
              1_000_000,
      },
    ];
  });
}

/**
 * The usage of each role for the table: from the calls when the run kept them, and else from the
 * totals per role that every record has, with no model, count or cost.
 */
export function usageOf(detail: RunDetail): RoleUsage[] {
  const { calls, models } = callsOf(detail);
  if (calls.length > 0 || models !== undefined) return usageByRole(calls, models);
  const totals = detail.summary.running ? undefined : detail.record?.usage;
  if (totals === undefined) return [];
  return (["planner", "painter", "critic"] as const).flatMap((role) => {
    const u = totals[role];
    if (u === undefined || u.inputTokens + u.outputTokens === 0) return [];
    const { inputTokens, outputTokens } = u;
    return [{ role, model: null, calls: null, inputTokens, outputTokens, costUsd: null }];
  });
}

/**
 * The versions of a run, from its record once it has one, and else from its iteration files.
 * While it runs, only the files of the iterations it has finished: a reused folder still holds
 * those of an earlier run.
 */
export function versionsOf(detail: RunDetail, files: IterationRecord[]): IterationRecord[] {
  // An ended run's record is its own: files beyond it are an earlier run's in the same folder.
  if (detail.record !== null && !detail.summary.running) return detail.record.iterations;
  const kept = detail.record?.iterations ?? [];
  const finished = detail.summary.running ? detail.progress?.scores.length : undefined;
  const mine = finished === undefined ? files : files.filter((it) => it.index <= finished);
  return kept.length >= mine.length ? kept : mine;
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

/** An item of two runs, for the comparison. */
export interface Compared {
  name: string;
  /** What each of the two has; "記録なし" where only the other says. */
  values: [string, string];
}

/** What differs between two runs, and what is the same. What neither says is in neither. */
export function compareRuns(
  a: RunSummary,
  b: RunSummary,
): { different: Compared[]; same: { name: string; value: string }[] } {
  const number = (n: number | null) => (n === null ? null : `${n}`);
  const items: [string, (r: RunSummary) => string | null][] = [
    ["お題", (r) => r.brief],
    ["状態", (r) => (r.state === null ? null : stateLabel(r.state))],
    ["点数", (r) => number(r.finalScore)],
    ["反復", (r) => number(r.iterations)],
    // A run without a Planner is one that says so.
    ["Planner", (r) => (r.models === null ? null : (r.models.planner ?? "なし"))],
    ["Painter", (r) => r.models?.painter ?? null],
    ["Critic", (r) => r.models?.critic ?? null],
    ["費用の目安", (r) => (r.spentUsd === null ? null : usd(r.spentUsd))],
    [
      "絵の大きさ",
      (r) => (r.imageSize === null ? null : `${r.imageSize.width}×${r.imageSize.height}`),
    ],
  ];
  const different: Compared[] = [];
  const same: { name: string; value: string }[] = [];
  for (const [name, of] of items) {
    const [x, y] = [of(a), of(b)];
    if (x === null && y === null) continue;
    if (x !== null && x === y) same.push({ name, value: x });
    else different.push({ name, values: [x ?? "記録なし", y ?? "記録なし"] });
  }
  return { different, same };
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

/** Two versions to show a person side by side, unnamed, in the order to show them. */
export interface BlindPair {
  left: number;
  right: number;
  /** The Critic's comparison of the two, revealed after the person has chosen. */
  critic?: { picked: number | null; verdict: string };
}

const pairKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);

/**
 * The next pair a person has not compared yet: first those the Critic compared (a version and the
 * one it was painted from), so the two can be checked against each other, then any other two.
 * Only versions this run drew, since only they have a picture here. `coin` picks the order, so the
 * newer version is not always on one side.
 */
export function nextPair(
  iterations: readonly IterationRecord[],
  preferences: readonly PreferenceEntry[],
  coin: () => boolean = () => Math.random() < 0.5,
): BlindPair | undefined {
  const done = new Set(preferences.map((p) => pairKey(p.versions[0], p.versions[1])));
  const drawn = new Set(iterations.map((it) => it.index));
  const order = (a: number, b: number, critic?: BlindPair["critic"]): BlindPair => ({
    ...(coin() ? { left: a, right: b } : { left: b, right: a }),
    ...(critic !== undefined ? { critic } : {}),
  });
  for (const it of [...iterations].reverse()) {
    const base = baseOf(it);
    const v = it.comparison?.verdict;
    if (v === undefined || !drawn.has(base) || done.has(pairKey(base, it.index))) continue;
    // A tie or a failed comparison still says what the Critic made of the two.
    return order(base, it.index, {
      picked: v === "better" ? it.index : v === "worse" ? base : null,
      verdict: COMPARISON_LABEL[v],
    });
  }
  const ids = [...drawn].sort((a, b) => b - a);
  for (const a of ids) {
    for (const b of ids) {
      if (b < a && !done.has(pairKey(a, b))) return order(b, a);
    }
  }
  return undefined;
}

/** How often a person agreed with the Critic, always with the count it rests on. */
export function agreementLine(a: Agreement): string {
  if (a.total === 0) return "人の好みと Critic の比較を照らし合わせた組はまだありません";
  const pct = Math.round((a.agree / a.total) * 100);
  return `人の好みと Critic の比較が一致: ${a.total} 組のうち ${a.agree} 組（${pct}%）`;
}

/** The models a run would use, by role. An undefined Planner means none. */
export interface ChosenModels {
  planner?: string;
  painter: string;
  critic: string;
}

/**
 * What a run with these models and this many iterations would likely cost, from the ended runs that
 * used the same models (D8): their mean spend per iteration, times the iterations. Undefined when no
 * such run kept its spend.
 */
export function estimateSpend(
  runs: RunSummary[],
  models: ChosenModels,
  iterations: number,
): { usd: number; runs: number } | undefined {
  const same = runs.filter(
    (r) =>
      !r.running &&
      r.spentUsd !== null &&
      (r.iterations ?? 0) > 0 &&
      r.models?.painter === models.painter &&
      r.models.critic === models.critic &&
      r.models.planner === models.planner,
  );
  if (same.length === 0) return undefined;
  const perIteration =
    same.reduce((sum, r) => sum + (r.spentUsd ?? 0) / (r.iterations ?? 1), 0) / same.length;
  return { usd: perIteration * iterations, runs: same.length };
}

/** Whether a run from the pages needs a spending limit: unless no role is billed (D8). */
export function needsBudget(workflow: (id: string) => boolean, models: ChosenModels): boolean {
  return [models.planner, models.painter, models.critic].some(
    (id) => id !== undefined && !workflow(id),
  );
}

// ---- The models to choose from ----

/** What there is to know about a model before it is chosen, below the field. */
export function profileNote(p: ProfileChoice): string {
  const price =
    p.pricing === null
      ? "Claude Code の workflow"
      : `入力 $${p.pricing.inputPerMTok}・出力 $${p.pricing.outputPerMTok}（100万トークンあたり）`;
  return [price, ...(p.vision ? [] : ["画像を見られません"])].join("・");
}

/** The models that cannot be chosen, by what is missing for them. */
export function missingLines(profiles: ProfileChoice[]): string[] {
  const by = new Map<string, string[]>();
  for (const p of profiles) {
    if (p.missing !== undefined) by.set(p.missing, [...(by.get(p.missing) ?? []), p.id]);
  }
  return [...by].map(([missing, ids]) => `${missing} が未設定: ${ids.join("、")}`);
}
