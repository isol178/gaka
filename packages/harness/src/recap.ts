// Recap: a short, human-readable account of one run, built only from its SessionRecord.
// No model is called, so a recap costs nothing and the same record always gives the same text.
import type { Painting } from "@gaka/dsl";
import type { LineageStep } from "./branch.ts";
import { COMPARISON_LABEL } from "./compare.ts";
import { CHECK_LABEL, findingLine, gazeLine, gazePlanLines } from "./labels.ts";
import { requirementLine } from "./requirements.ts";
import { baseOf, isRewound, versionName } from "./rewind.ts";
import {
  changedLayers,
  type IterationRecord,
  removedLayers,
  reorderedLayers,
  type SessionRecord,
  type SessionStatus,
} from "./session.ts";
import { hasUnmetered, type ModelRecord, recordCostUsd } from "./usage.ts";
import { versionLabel } from "./version.ts";

export interface RecapOptions {
  /**
   * Profile ids per role. Without it, the record's own models are used; a session.json from before
   * they were kept has none.
   */
  models?: { planner?: string; painter: string; critic: string };
  /** Total spend in USD. Without it, worked out at the prices the record kept, if any. */
  costUsd?: number;
  /** The error message when the session aborted. */
  error?: string;
  /**
   * The runs this one branched from, nearest first (see lineage()). Without it, only the record's
   * own parent is shown.
   */
  lineage?: LineageStep[];
}

const STATUS_LABEL: Record<SessionStatus, string> = {
  done: "完成（Critic が完成と判断）",
  max_iterations: "反復の上限に達して終了",
  target_score: "目標点に到達して終了",
  budget: "予算に達する前に終了",
  declined: "構図の大きな変更を見送って終了",
  plan_rejected: "計画を却下して終了",
  stopped: "途中で止めて終了",
  invalid_output: "有効な出力が得られず終了",
  refused: "モデルが応答を拒否して終了",
  error: "エラーで中断",
};

/** A role's model as the recap names it: the profile, and the provider's name when it differs. */
function modelName(m: ModelRecord): string {
  return m.model === m.profile ? m.profile : `${m.profile}（${m.model}）`;
}

/** The profile ids per role that the record kept, for a recap without them in its options. */
function keptModels(record: SessionRecord): RecapOptions["models"] {
  const kept = record.models;
  if (kept === undefined) return undefined;
  return {
    ...(kept.planner !== undefined ? { planner: modelName(kept.planner) } : {}),
    painter: modelName(kept.painter),
    critic: modelName(kept.critic),
  };
}

/** Image file written by runSession for an iteration. */
export function iterationImage(index: number): string {
  return `iter-${String(index).padStart(2, "0")}.png`;
}

/** Makes text safe for one Markdown table cell: backslashes first, so `\|` stays a literal pipe. */
function cell(text: string): string {
  return text.replace(/\r?\n/g, " ").replace(/\\/g, "\\\\").replace(/\|/g, "\\|").trim() || "—";
}

function nextStep(it: IterationRecord): string {
  if (it.critique.done) return "完成";
  if (it.critique.fixes.length === 0) return "—";
  return it.critique.fixes.map((f) => `${f.layer}: ${f.instruction}`).join(" / ");
}

/** How findings became requirements and how those went, revision by revision. */
function requirementLines(iterations: IterationRecord[]): string[] {
  const out: string[] = [];
  for (const it of iterations) {
    const d = it.definition;
    if (d === undefined) continue;
    if (out.length === 0) out.push("## 指摘と要件", "");
    out.push(`### 反復 ${it.index}`, "");
    if ("failed" in d) {
      const why = {
        refused: "Planner が応答を拒否した",
        invalid_output: "Planner が使える応答を返さなかった",
        error: `Planner を呼び出せなかった（${cell(d.error ?? "")}）`,
      }[d.failed];
      out.push(`${why}ので、Critic の指示をそのまま Painter に渡した。`, "");
      continue;
    }
    const textOf = (id: string) => {
      const f = d.findings.find((x) => x.id === id);
      return cell(f === undefined ? "" : findingLine(f));
    };
    for (const n of d.needs) {
      out.push(`- 要求: ${cell(n.need)}`);
      for (const id of n.from) out.push(`  - 指摘 ${id}: ${textOf(id)}`);
      for (const r of d.requirements.filter((x) => x.need === n.id)) {
        const c = it.critique.checks?.find((x) => x.id === r.id);
        const went = c === undefined ? "" : ` → ${CHECK_LABEL[c.result]}（${cell(c.evidence)}）`;
        out.push(`  - 要件 ${cell(requirementLine(r))}${went}`);
      }
    }
    if (d.keep.length > 0) out.push(`- 保つ点: ${cell(d.keep.join(" / "))}`);
    for (const t of d.triage) {
      if (t.decision === "adopt") continue;
      const what = t.decision === "defer" ? "後回し" : "見送り";
      out.push(`- ${what} ${t.finding}: ${textOf(t.finding)}（理由: ${cell(t.reason ?? "")}）`);
    }
    out.push("");
  }
  return out;
}

export function renderRecap(record: SessionRecord, opts: RecapOptions = {}): string {
  const out: string[] = [];
  const iterations = record.iterations;
  out.push("# 振り返り", "");
  out.push(`お題: ${record.brief}`, "");

  out.push("## 結果", "");
  out.push(`- 状態: ${STATUS_LABEL[record.status]}`);
  if (opts.error) out.push(`- エラー: ${cell(opts.error)}`);
  const last = iterations.at(-1);
  if (record.finalIteration !== undefined) {
    out.push(`- 完成とした版: ${versionName(record.finalIteration)}（人が選択）`);
  } else if (last?.comparison?.verdict === "worse") {
    out.push(
      `- 注意: 最後の版は、${versionName(baseOf(last), "より悪くなったと Critic が判断しました")}`,
    );
  }
  out.push(
    `- 最終スコア: ${record.finalScore ?? "—"}`,
    `- 反復: ${iterations.length} 回`,
    `- 観察条件: ${record.observation}`,
  );
  if (record.style) out.push(`- 画風メモ: \`${record.style.source}\``);
  const models = opts.models ?? keptModels(record);
  if (models) {
    const m = models;
    out.push(
      `- モデル: ${m.planner ? `Planner ${m.planner} / ` : ""}Painter ${m.painter} / Critic ${m.critic}`,
    );
  }
  if (record.gaka !== undefined) out.push(`- Gaka: ${versionLabel(record.gaka)}`);
  const scores = iterations.map((it) => it.critique.score);
  if (scores.length > 1) out.push(`- 点数の推移: ${scores.join(" → ")}`);
  const limits = record.limits;
  if (limits?.budgetUsd !== undefined) {
    out.push(`- 予算: $${limits.budgetUsd} のうち $${limits.spentUsd.toFixed(4)} を使用`);
  }
  if (limits?.targetScore !== undefined) out.push(`- 目標点: ${limits.targetScore}`);
  if (limits?.maxLayers !== undefined) out.push(`- レイヤー数の上限: ${limits.maxLayers}`);
  if (limits?.maxOps !== undefined) out.push(`- 命令数の上限: ${limits.maxOps}`);
  out.push("");

  const line: LineageStep[] = opts.lineage ?? (record.parent ? [record.parent] : []);
  if (line.length > 0) {
    out.push("## 分岐の履歴", "");
    line.forEach((step, n) => {
      const label = n === 0 ? "出発点" : `${n + 1} つ前`;
      const score = step.score !== undefined ? `（${step.score} 点）` : "";
      const note = step.note !== undefined ? `。指示: ${cell(step.note)}` : "";
      out.push(`- ${label}: \`${step.run}\` の反復 ${step.iteration}${score}${note}`);
    });
    out.push("");
  }

  if (record.decisions && record.decisions.length > 0) {
    out.push("## 構図の大きな変更", "");
    for (const d of record.decisions) {
      const who =
        d.by === "auto" ? "自動で続行" : d.approved ? "続行（人が判断）" : "見送り（人が判断）";
      const what =
        d.requirements === undefined
          ? `指示: ${cell(d.fixes.map((f) => `${f.layer}: ${f.instruction}`).join(" / "))}`
          : `要件: ${cell(d.requirements.map(requirementLine).join(" / "))}`;
      out.push(`- 反復 ${d.iteration} の前: ${who}。${cell(d.reasons.join("、"))}。${what}`);
    }
    out.push("");
  }

  const rewound = iterations.filter(isRewound);
  if (rewound.length > 0) {
    out.push("## 前の版への巻き戻し", "");
    for (const it of rewound) {
      const d = it.definition;
      const why = d !== undefined && !("failed" in d) ? d.baseReason : undefined;
      const who =
        it.baseBy === "planner"
          ? `Planner が選択${why === undefined ? "" : `: ${cell(why)}`}`
          : "人が選択";
      out.push(`- 反復 ${it.index} は、${versionName(baseOf(it), "から描き直した")}（${who}）`);
    }
    out.push("");
  }

  const noted = iterations.filter((it) => it.notes?.some((n) => n.text !== undefined));
  if (noted.length > 0) {
    out.push("## 途中で追加した指示", "");
    for (const it of noted) {
      for (const n of it.notes ?? []) {
        if (n.text !== undefined) out.push(`- 反復 ${it.index}: ${cell(n.text)}`);
      }
    }
    out.push("");
  }

  if (record.plan) {
    const p = record.plan;
    out.push("## 計画", "");
    out.push(`- 構図: ${cell(p.composition)}`);
    for (const line of gazePlanLines(p)) out.push(`- ${cell(line)}`);
    out.push(`- パレット: ${p.palette.map((c) => `\`${c}\``).join(" ")}`);
    out.push("- レイヤー:");
    for (const l of p.layers) out.push(`  - \`${l.id}\`: ${cell(l.intent)}`);
    out.push("- 完成条件:");
    for (const d of p.doneWhen) out.push(`  - ${cell(d)}`);
    if (record.plannerAttempts > 1) out.push(`- 計画の再試行: ${record.plannerAttempts - 1} 回`);
    out.push("");
  }

  if (record.planReviews && record.planReviews.length > 0) {
    out.push("## 計画の承認", "");
    for (const r of record.planReviews) {
      const what =
        r.verdict === "approve"
          ? "承認"
          : r.verdict === "reject"
            ? "却下"
            : `修正を依頼: ${cell(r.note ?? "")}`;
      out.push(`- ${r.round} 版目: ${what}`);
    }
    const last = record.planReviews.at(-1);
    if (record.status === "plan_rejected" && last?.verdict === "revise") {
      out.push("- 作り直しの上限に達したので、描かずに終えました");
    }
    out.push("");
  }

  out.push(...requirementLines(iterations));

  const read = iterations.filter((it) => it.critique.composition !== undefined);
  if (read.length > 0) {
    out.push("## 視線の順（推定）", "");
    out.push("Critic の推定で、人の視線を測ったものではない。", "");
    for (const it of read) {
      const c = it.critique.composition;
      if (c === undefined) continue;
      const problems = (c.problems ?? []).join(" / ") || "なし";
      out.push(`- 反復 ${it.index}: ${cell(gazeLine(c))}。構図の問題: ${cell(problems)}`);
    }
    out.push("");
  }

  if (iterations.length > 0) {
    out.push("## 反復ごと", "");
    out.push("| 反復 | 点数 | 描いたレイヤー | 再試行 | 見せた画像 | 次への指示 |");
    out.push("|---|---|---|---|---|---|");
    const byIndex = new Map<number, Painting>(iterations.map((it) => [it.index, it.painting]));
    for (const it of iterations) {
      const prev = byIndex.get(baseOf(it));
      const removed = removedLayers(prev, it.painting);
      const layers =
        (changedLayers(prev, it.painting).join(", ") || "なし") +
        (reorderedLayers(prev, it.painting) ? "（並べ替えあり）" : "") +
        (removed.length > 0 ? `（消した: ${removed.join(", ")}）` : "");
      const retries =
        it.painterAttempts - 1 + (it.criticAttempts - 1) + ((it.definition?.attempts ?? 1) - 1);
      out.push(
        `| ${it.index} | ${it.critique.score} | ${cell(layers)} | ${retries} | ${cell(
          it.imagesShown.join(", "),
        )} | ${cell(nextStep(it))} |`,
      );
    }
    out.push("");

    const compared = iterations.filter((it) => it.comparison !== undefined);
    if (compared.length > 0) {
      out.push("## 前の版との比較", "");
      out.push("順番を入れ替えて2回比べ、答えが一致しなければ引き分けとする。", "");
      for (const it of compared) {
        const c = it.comparison;
        if (c === undefined) continue;
        const why = c.error ?? (c.votes.map((v) => v.reason).join(" / ") || "絵は前の版と同じ");
        const versus = isRewound(it) ? `（${versionName(baseOf(it), "と比較")}）` : "";
        out.push(`- 反復 ${it.index}${versus}: ${COMPARISON_LABEL[c.verdict]}。${cell(why)}`);
      }
      out.push("");
    }

    out.push("## 各反復の絵", "");
    for (const it of iterations) {
      const img = iterationImage(it.index);
      out.push(`<img src="${img}" width="240" alt="反復 ${it.index}（${it.critique.score} 点）">`);
    }
    out.push("");
  }

  out.push("## トークンと費用", "");
  out.push("| 役割 | 入力 | 出力 | 画像（見積もり） |");
  out.push("|---|---|---|---|");
  const roles: [string, keyof SessionRecord["usage"]][] = [
    ["Planner", "planner"],
    ["Painter", "painter"],
    ["Critic", "critic"],
  ];
  for (const [label, key] of roles) {
    const u = record.usage[key];
    if (record.models?.[key]?.unmetered) {
      out.push(`| ${label} | 記録なし | 記録なし | ${u.imageTokens} |`);
      continue;
    }
    if (key === "planner" && u.inputTokens + u.outputTokens === 0) continue;
    out.push(`| ${label} | ${u.inputTokens} | ${u.outputTokens} | ${u.imageTokens} |`);
  }
  out.push("");
  const cost = opts.costUsd ?? recordCostUsd(record);
  if (cost !== undefined) out.push(`費用: $${cost.toFixed(4)}`, "");
  else if (hasUnmetered(record.models)) {
    out.push("費用: 記録なし（Claude Code の workflow で描いたので、使用量を受け取れない）", "");
  }
  return out.join("\n");
}
