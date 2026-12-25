import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parsePainting } from "@gaka/dsl";
import {
  type CapabilityProfile,
  changedLayers,
  checkStyle,
  costUsd,
  createAdapter,
  loadStart,
  type ModelAdapter,
  observe,
  type PlanVerdict,
  REPO_ROOT,
  RecordingAdapter,
  requiredEnv,
  runSession,
  ScriptedAdapter,
  type ScriptedTurn,
  SessionError,
  type SessionRecord,
  toCassette,
} from "@gaka/harness";
import { renderPainting } from "@gaka/renderer/node";
import { JudgeError, judge } from "./judge.ts";
import { type Case, repoPath } from "./suite.ts";

export interface CaseResult {
  suite: string;
  caseId: string;
  /** Distinguishes matrix cells of one case, e.g. "painter/critic/B#1". */
  variant?: string;
  pass: boolean;
  skipped?: string;
  errors: string[];
  metrics: Record<string, number | string | boolean | null>;
  durationMs: number;
}

export interface RunContext {
  suite: string;
  profiles: Map<string, CapabilityProfile>;
  env: NodeJS.ProcessEnv;
  /** Running total for the live-tier cost guard. */
  spentUsd: number;
  maxCostUsd: number;
  /** Where live runs save their replies as replay cassettes. Not saved when unset. */
  cassetteDir?: string;
}

function profileOf(ctx: RunContext, id: string): CapabilityProfile {
  const p = ctx.profiles.get(id);
  if (!p) throw new Error(`unknown model profile '${id}'`);
  return p;
}

function loadPainting(path: string) {
  const r = parsePainting(readFileSync(repoPath(path), "utf8"));
  if (!r.ok) throw new Error(`${path}: ${r.errors.join("; ")}`);
  return r.painting;
}

/** Env vars the profiles need that are not set. Checked up front so a missing key is a skip, not a failure. */
function missingEnv(ctx: RunContext, ...profiles: CapabilityProfile[]): string[] {
  return [...new Set(profiles.flatMap(requiredEnv))].filter((k) => !ctx.env[k]);
}

function sessionMetrics(record: SessionRecord): CaseResult["metrics"] {
  const iters = record.iterations;
  return {
    status: record.status,
    iterations: iters.length,
    finalScore: record.finalScore ?? null,
    retries:
      Math.max(0, record.plannerAttempts - 1) +
      iters.reduce((n, it) => n + it.painterAttempts - 1 + it.criticAttempts - 1, 0),
    inputTokens:
      record.usage.planner.inputTokens +
      record.usage.painter.inputTokens +
      record.usage.critic.inputTokens,
    outputTokens:
      record.usage.planner.outputTokens +
      record.usage.painter.outputTokens +
      record.usage.critic.outputTokens,
    imageTokens: record.usage.critic.imageTokens,
    painterImageTokens: record.usage.painter.imageTokens,
    planned: record.plan !== undefined,
  };
}

async function runOne(
  c: Case,
  ctx: RunContext,
): Promise<Omit<CaseResult, "suite" | "caseId" | "durationMs">[]> {
  switch (c.kind) {
    case "schema": {
      const dir = repoPath(c.dir);
      const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
      const errors = files.flatMap((f) => {
        const r = parsePainting(readFileSync(join(dir, f), "utf8"));
        if (c.expect === "valid" && !r.ok) return [`${f}: ${r.errors.join("; ")}`];
        if (c.expect === "invalid" && r.ok) return [`${f}: unexpectedly valid`];
        return [];
      });
      return [
        { pass: files.length > 0 && errors.length === 0, errors, metrics: { files: files.length } },
      ];
    }
    case "render-determinism": {
      const p = loadPainting(c.painting);
      const a = renderPainting(p).pixelHash;
      const b = renderPainting(p).pixelHash;
      return [
        { pass: a === b, errors: a === b ? [] : [`hash ${a} != ${b}`], metrics: { pixelHash: a } },
      ];
    }
    case "metrics": {
      const png = renderPainting(loadPainting(c.painting)).png;
      const profile = profileOf(ctx, "scripted");
      const m = observe({
        png,
        condition: "numeric",
        criticProfile: profile,
        imageTokenBudget: 0,
      }).metrics;
      const errors: string[] = [];
      const metrics: CaseResult["metrics"] = {};
      for (const [key, [lo, hi]] of Object.entries(c.expect)) {
        const v = m[key];
        metrics[key] = typeof v === "number" ? v : null;
        if (typeof v !== "number" || v < lo || v > hi)
          errors.push(`${key}=${String(v)} not in [${lo}, ${hi}]`);
      }
      return [{ pass: errors.length === 0, errors, metrics }];
    }
    case "replay-session": {
      const cassette = JSON.parse(readFileSync(repoPath(c.cassette), "utf8")) as {
        planner?: ScriptedTurn[];
        painter: ScriptedTurn[];
        critic: ScriptedTurn[];
      };
      const start =
        c.from === undefined
          ? undefined
          : loadStart(repoPath(c.from), {
              base: REPO_ROOT,
              ...(c.note !== undefined ? { note: c.note } : {}),
            });
      const style =
        c.style === undefined
          ? undefined
          : checkStyle({ source: `${c.id} (suite)`, text: c.style });
      const limits = {
        ...(c.targetScore !== undefined ? { targetScore: c.targetScore } : {}),
        ...(c.budgetUsd !== undefined ? { budgetUsd: c.budgetUsd } : {}),
        ...(c.maxLayers !== undefined ? { maxLayers: c.maxLayers } : {}),
        ...(c.maxOps !== undefined ? { maxOps: c.maxOps } : {}),
      };
      const record = await runSession({
        brief: c.brief,
        canvas: start?.from.painting.canvas ?? c.canvas ?? { width: 256, height: 192, seed: 42 },
        ...(start ? { from: start.from } : {}),
        ...(c.notes !== undefined ? { notes: scriptedNotes(c.notes) } : {}),
        ...(style ? { style } : {}),
        ...(c.compare !== undefined ? { compare: c.compare } : {}),
        ...(c.planReviews !== undefined ? { reviewPlan: scriptedPlanReviews(c.planReviews) } : {}),
        painter: new ScriptedAdapter(profileOf(ctx, c.painter ?? "scripted"), cassette.painter),
        critic: new ScriptedAdapter(profileOf(ctx, c.critic ?? "scripted"), cassette.critic),
        ...(cassette.planner
          ? { planner: new ScriptedAdapter(profileOf(ctx, "scripted"), cassette.planner) }
          : {}),
        maxIterations: c.maxIterations ?? 5,
        maxRetries: c.maxRetries ?? 2,
        observation: c.condition,
        imageTokenBudget: c.imageTokenBudget ?? 4000,
        ...(Object.keys(limits).length > 0 ? { limits } : {}),
      });
      const metrics = sessionMetrics(record);
      const e = c.expect;
      const errors: string[] = [];
      const check = (ok: boolean, msg: string) => {
        if (!ok) errors.push(msg);
      };
      if (e.status) check(record.status === e.status, `status ${record.status} != ${e.status}`);
      if (style) check(record.style?.text === style.text, "the style memo was not recorded");
      if (e.planned !== undefined)
        check(
          (record.plan !== undefined) === e.planned,
          `planned ${record.plan !== undefined} != ${e.planned}`,
        );
      if (e.planRounds !== undefined)
        check(
          (record.planReviews?.length ?? 0) === e.planRounds,
          `planRounds ${record.planReviews?.length ?? 0} != ${e.planRounds}`,
        );
      if (e.iterations !== undefined)
        check(
          metrics.iterations === e.iterations,
          `iterations ${metrics.iterations} != ${e.iterations}`,
        );
      if (e.maxRetries !== undefined)
        check(
          Number(metrics.retries) <= e.maxRetries,
          `retries ${metrics.retries} > ${e.maxRetries}`,
        );
      if (e.minFinalScore !== undefined)
        check(
          (record.finalScore ?? -1) >= e.minFinalScore,
          `finalScore ${record.finalScore} < ${e.minFinalScore}`,
        );
      if (e.maxImageTokens !== undefined)
        check(
          Number(metrics.imageTokens) <= e.maxImageTokens,
          `imageTokens ${metrics.imageTokens} > ${e.maxImageTokens}`,
        );
      if (e.comparisonLast !== undefined) {
        const verdict = record.iterations.at(-1)?.comparison?.verdict ?? "none";
        check(verdict === e.comparisonLast, `comparison ${verdict} != ${e.comparisonLast}`);
      }
      if (e.painterImagesLast) {
        const shown = record.iterations.at(-1)?.painterImages ?? [];
        check(
          JSON.stringify(shown) === JSON.stringify(e.painterImagesLast),
          `painterImages ${JSON.stringify(shown)} != ${JSON.stringify(e.painterImagesLast)}`,
        );
      }
      if (e.finalLayers) {
        const ids = record.finalPainting?.layers.map((l) => l.id) ?? [];
        check(
          JSON.stringify(ids) === JSON.stringify(e.finalLayers),
          `finalLayers ${JSON.stringify(ids)} != ${JSON.stringify(e.finalLayers)}`,
        );
      }
      if (e.changedLayersLast) {
        const last = record.iterations.at(-1)?.painting;
        const before = record.iterations.at(-2)?.painting ?? start?.from.painting;
        const changed = last === undefined ? [] : changedLayers(before, last);
        check(
          JSON.stringify(changed) === JSON.stringify(e.changedLayersLast),
          `changedLayers ${JSON.stringify(changed)} != ${JSON.stringify(e.changedLayersLast)}`,
        );
      }
      if (e.imagesShownLast) {
        const shown = record.iterations.at(-1)?.imagesShown ?? [];
        check(
          JSON.stringify(shown) === JSON.stringify(e.imagesShownLast),
          `imagesShown ${JSON.stringify(shown)} != ${JSON.stringify(e.imagesShownLast)}`,
        );
      }
      return [{ pass: errors.length === 0, errors, metrics }];
    }
    case "live-session": {
      const out: Omit<CaseResult, "suite" | "caseId" | "durationMs">[] = [];
      // A missing judge key must not fail the case: live results are recorded per variant and never
      // gate. Without the key the sessions still run and only the judge score is left out.
      const judgeProfile = c.judge ? profileOf(ctx, c.judge) : undefined;
      const judgeMissing = judgeProfile ? missingEnv(ctx, judgeProfile) : [];
      const judgeModel: ModelAdapter | undefined =
        judgeProfile && judgeMissing.length === 0
          ? createAdapter(judgeProfile, ctx.env)
          : undefined;
      for (const pair of c.pairs) {
        for (const condition of c.conditions) {
          for (let rep = 1; rep <= (c.repeats ?? 1); rep++) {
            const variant = `${pair.planner ? `${pair.planner}>` : ""}${pair.painter}/${pair.critic}/${condition}#${rep}`;
            if (ctx.spentUsd >= ctx.maxCostUsd) {
              out.push({
                variant,
                pass: false,
                skipped: `cost guard: $${ctx.spentUsd.toFixed(2)} spent`,
                errors: [],
                metrics: {},
              });
              continue;
            }
            const pp = profileOf(ctx, pair.painter);
            const cp = profileOf(ctx, pair.critic);
            const lp = pair.planner ? profileOf(ctx, pair.planner) : undefined;
            const missing = missingEnv(ctx, pp, cp, ...(lp ? [lp] : []));
            if (missing.length > 0) {
              out.push({
                variant,
                pass: false,
                skipped: `missing env ${missing.join(", ")}`,
                errors: [],
                metrics: {},
              });
              continue;
            }
            let record: SessionRecord;
            const errors: string[] = [];
            const painter = new RecordingAdapter(createAdapter(pp, ctx.env));
            const critic = new RecordingAdapter(createAdapter(cp, ctx.env));
            const planner = lp ? new RecordingAdapter(createAdapter(lp, ctx.env)) : undefined;
            try {
              record = await runSession({
                brief: c.brief,
                canvas: c.canvas ?? { width: 1024, height: 768, seed: 42 },
                painter,
                critic,
                ...(planner ? { planner } : {}),
                maxIterations: c.maxIterations ?? 5,
                maxRetries: c.maxRetries ?? 2,
                observation: condition,
                imageTokenBudget: c.imageTokenBudget ?? 4000,
              });
            } catch (err) {
              if (!(err instanceof SessionError)) {
                out.push({ variant, pass: false, errors: [(err as Error).message], metrics: {} });
                continue;
              }
              // The calls made before the failure were billed: count them toward the guard.
              record = err.record;
              errors.push(err.message);
            }
            if (ctx.cassetteDir) {
              const dir = join(ctx.cassetteDir, ctx.suite, c.id);
              mkdirSync(dir, { recursive: true });
              const cassette = toCassette(
                `Recorded by live eval ${ctx.suite}/${c.id} [${variant}]: status ${record.status}.`,
                { ...(planner ? { planner } : {}), painter, critic },
              );
              const file = `${variant.replace(/[^A-Za-z0-9._-]+/g, "_")}.json`;
              writeFileSync(join(dir, file), `${JSON.stringify(cassette, null, 2)}\n`);
            }
            const metrics = sessionMetrics(record);
            const cost =
              (lp ? costUsd(lp, record.usage.planner) : 0) +
              costUsd(pp, record.usage.painter) +
              costUsd(cp, record.usage.critic);
            metrics.costUsd = Number(cost.toFixed(4));
            ctx.spentUsd += cost;
            const ok =
              errors.length === 0 &&
              record.status !== "invalid_output" &&
              record.status !== "refused";
            if (ok && judgeMissing.length > 0) {
              metrics.judgeSkipped = `missing env ${judgeMissing.join(", ")}`;
            } else if (ok && judgeModel && record.finalPainting) {
              // A judge failure is the judge's problem: keep the session's own result and metrics.
              try {
                const j = await judge(
                  judgeModel,
                  c.brief,
                  renderPainting(record.finalPainting).png,
                );
                metrics.judgeScore = j.score.score;
                // Judge spend counts toward the cost guard but not the run's efficiency metrics.
                ctx.spentUsd += costUsd(judgeModel.profile, j.usage);
              } catch (err) {
                metrics.judgeError = (err as Error).message;
                if (err instanceof JudgeError)
                  ctx.spentUsd += costUsd(judgeModel.profile, err.usage);
              }
            }
            out.push({ variant, pass: ok, errors, metrics });
          }
        }
      }
      return out;
    }
  }
}

/** A person who answers each plan with the next scripted verdict. Running out is a suite error. */
function scriptedPlanReviews(
  answers: { verdict: "approve" | "reject" | "revise"; note?: string }[],
): () => Promise<PlanVerdict> {
  let next = 0;
  return async () => {
    const a = answers[next++];
    if (a === undefined) throw new Error("planReviews ran out before the plan was approved");
    return a.verdict === "revise"
      ? { verdict: "revise", note: a.note ?? "" }
      : { verdict: a.verdict };
  };
}

/** An inbox that hands every note over at the first read, as if sent before the first revision. */
function scriptedNotes(texts: string[]): () => { text: string; at: string }[] {
  let given = false;
  return () => {
    if (given) return [];
    given = true;
    return texts.map((text, n) => ({
      text,
      at: `2026-01-01T00:00:${String(n).padStart(2, "0")}Z`,
    }));
  };
}

export async function runCase(c: Case, ctx: RunContext): Promise<CaseResult[]> {
  const started = performance.now();
  try {
    const results = await runOne(c, ctx);
    const durationMs = Math.round(performance.now() - started);
    return results.map((r) => ({ suite: ctx.suite, caseId: c.id, durationMs, ...r }));
  } catch (err) {
    return [
      {
        suite: ctx.suite,
        caseId: c.id,
        pass: false,
        errors: [(err as Error).message],
        metrics: {},
        durationMs: Math.round(performance.now() - started),
      },
    ];
  }
}
