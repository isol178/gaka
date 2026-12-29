import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parsePainting } from "@gaka/dsl";
import {
  type Aspect,
  baseOf,
  type CapabilityProfile,
  changedLayers,
  checkStyle,
  costUsd,
  createAdapter,
  loadStart,
  type ModelAdapter,
  type ModelRequest,
  observe,
  type PersonNote,
  type PlanVerdict,
  REPO_ROOT,
  RecordingAdapter,
  requiredEnv,
  runSession,
  ScriptedAdapter,
  type ScriptedTurn,
  SessionError,
  type SessionEvent,
  type SessionRecord,
  scriptReport,
  toCassette,
  usageOfCalls,
} from "@gaka/harness";
import { renderPainting } from "@gaka/renderer/node";
import { JudgeError, judge } from "./judge.ts";
import { type Case, type LivePair, repoPath } from "./suite.ts";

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
  /** Where live runs save every version of the painting and the session record. Not saved when unset. */
  sessionDir?: string;
  /** Called with every request a replayed session sends, as the model would get it. */
  onRequest?: (role: ReplayRole, req: ModelRequest) => void;
}

export type ReplayRole = "planner" | "painter" | "critic";

/** A scripted model whose requests can be read while the case runs. */
function replayAdapter(
  ctx: RunContext,
  role: ReplayRole,
  profileId: string,
  turns: ScriptedTurn[],
): ModelAdapter {
  const inner = new ScriptedAdapter(profileOf(ctx, profileId), turns);
  return {
    profile: inner.profile,
    complete: (req) => {
      ctx.onRequest?.(role, req);
      return inner.complete(req);
    },
  };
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
      iters.reduce(
        (n, it) =>
          n + it.painterAttempts - 1 + it.criticAttempts - 1 + (it.definition?.attempts ?? 1) - 1,
        0,
      ),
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

/** What a live run says about the way it was revised, beyond the cost and the scores. */
export function revisionMetrics(record: SessionRecord): CaseResult["metrics"] {
  const iters = record.iterations;
  const checks = iters.flatMap((it) => it.critique.checks ?? []);
  return {
    // The Critic words a finding differently each time, so a fix for the same layer twice in a row
    // stands in for the same finding coming back.
    repeatedFixes: iters.slice(1).reduce((n, it, k) => {
      const before = new Set(iters[k]?.critique.fixes.map((f) => f.layer));
      return n + it.critique.fixes.filter((f) => before.has(f.layer)).length;
    }, 0),
    requirementsChecked: checks.length,
    requirementsMet: checks.filter((c) => c.result === "met").length,
    plannerWentBack: iters.filter((it) => it.baseBy === "planner" && it.base !== it.index - 1)
      .length,
    plannerFailed: iters.filter((it) => it.definition && "failed" in it.definition).length,
  };
}

/** The matrix cell a live run belongs to: its variant without the repeat number. */
export function liveCell(pair: LivePair, condition: string): string {
  const planner = pair.planner ? `${pair.planner}>` : "";
  const settings = `${pair.composition ? "+composition" : ""}${pair.requirements ? "+requirements" : ""}`;
  return `${planner}${pair.painter}/${pair.critic}${settings}/${condition}`;
}

/** A variant as a file name. */
export function fileStem(variant: string): string {
  return variant.replace(/[^A-Za-z0-9._-]+/g, "_");
}

function saveCassette(
  ctx: RunContext,
  caseId: string,
  variant: string,
  status: string,
  roles: Parameters<typeof toCassette>[1],
): void {
  if (!ctx.cassetteDir) return;
  const dir = join(ctx.cassetteDir, ctx.suite, caseId);
  mkdirSync(dir, { recursive: true });
  const cassette = toCassette(
    `Recorded by live eval ${ctx.suite}/${caseId} [${variant}]: status ${status}.`,
    roles,
  );
  writeFileSync(join(dir, `${fileStem(variant)}.json`), `${JSON.stringify(cassette, null, 2)}\n`);
}

function outDirOf(ctx: RunContext, caseId: string, variant: string): { outDir?: string } {
  if (!ctx.sessionDir) return {};
  return { outDir: join(ctx.sessionDir, ctx.suite, caseId, fileStem(variant)) };
}

const COMPOSITION_ASPECTS: ReadonlySet<string | undefined> = new Set([
  "focus",
  "flow",
  "balance",
  "values",
  "spacing",
  "depth",
] satisfies Aspect[]);

/** Shows real Critics a fixed painting once per repeat; nothing is painted. */
async function probeCritics(
  c: Extract<Case, { kind: "critic-probe" }>,
  ctx: RunContext,
): Promise<Omit<CaseResult, "suite" | "caseId" | "durationMs">[]> {
  const painting = loadPainting(c.painting);
  const out: Omit<CaseResult, "suite" | "caseId" | "durationMs">[] = [];
  for (const id of c.critics) {
    const profile = profileOf(ctx, id);
    const missing = missingEnv(ctx, profile);
    for (let rep = 1; rep <= (c.repeats ?? 1); rep++) {
      const variant = `${id}#${rep}`;
      const skipped =
        ctx.spentUsd >= ctx.maxCostUsd
          ? `cost guard: $${ctx.spentUsd.toFixed(2)} spent`
          : missing.length > 0
            ? `missing env ${missing.join(", ")}`
            : !profile.vision
              ? "the Critic does not accept images"
              : undefined;
      if (skipped !== undefined) {
        out.push({ variant, pass: false, skipped, errors: [], metrics: {} });
        continue;
      }
      const critic = new RecordingAdapter(createAdapter(profile, ctx.env));
      // The painter has one reply, the painting under test, so the session ends after its critique.
      // Three iterations are announced so that the Critic judges it as an early version.
      const painter = new RecordingAdapter(
        new ScriptedAdapter(profileOf(ctx, "scripted"), [{ text: JSON.stringify(painting) }]),
      );
      let record: SessionRecord;
      const errors: string[] = [];
      try {
        record = await runSession({
          brief: c.brief,
          canvas: painting.canvas,
          painter,
          critic,
          composition: true,
          maxIterations: 3,
          maxRetries: c.maxRetries ?? 2,
          observation: "B",
          imageTokenBudget: c.imageTokenBudget ?? 4000,
          ...outDirOf(ctx, c.id, variant),
        });
      } catch (err) {
        if (!(err instanceof SessionError)) {
          out.push({ variant, pass: false, errors: [(err as Error).message], metrics: {} });
          continue;
        }
        record = err.record;
        if (record.iterations.length === 0) errors.push(err.message);
      }
      saveCassette(ctx, c.id, variant, record.status, { painter, critic });
      const cost = costUsd(profile, record.usage.critic);
      ctx.spentUsd += cost;
      // A Critic that was not shown the painting cannot have missed anything in it.
      const seen = record.iterations[0]?.imagesShown.includes("thumbnail");
      if (seen === false) errors.push("the painting did not fit in imageTokenBudget");
      const critique = seen ? record.iterations[0]?.critique : undefined;
      if (critique === undefined && errors.length === 0) errors.push(`status ${record.status}`);
      const fixes = critique?.fixes ?? [];
      const metrics: CaseResult["metrics"] = {
        costUsd: Number(cost.toFixed(4)),
        // A Critic that never answered in a usable way found nothing, but that is an error, not a miss.
        ...(critique === undefined
          ? {}
          : {
              ...(c.problem
                ? { found: fixes.some((f) => f.aspect && c.problem?.includes(f.aspect)) }
                : {}),
              compositionFixes: fixes.filter((f) => COMPOSITION_ASPECTS.has(f.aspect)).length,
              readsComposition: critique.composition !== undefined,
              score: critique.score,
              // For a person to check that a matching aspect is really about the problem.
              fixes: fixes
                .map((f) => `[${f.aspect ?? "?"}] ${f.problem ?? f.instruction}`)
                .join(" / ")
                .replace(/[|\n]/g, " "),
            }),
      };
      out.push({ variant, pass: errors.length === 0, errors, metrics });
    }
  }
  return out;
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
      const notes = c.notes === undefined ? undefined : scriptedNotes(c.notes);
      const answers = [...(c.chosenVersions ?? [])];
      // A person who stops the run: once the iteration named has ended, as the pages or Ctrl+C would.
      const stop = new AbortController();
      if (c.stopAfter === 0) stop.abort();
      const onEvent = (e: SessionEvent) => {
        notes?.onEvent(e);
        if (e.type === "iteration" && e.iteration.index === c.stopAfter) stop.abort();
      };
      const record = await runSession({
        brief: c.brief,
        canvas: start?.from.painting.canvas ?? c.canvas ?? { width: 256, height: 192, seed: 42 },
        ...(start ? { from: start.from } : {}),
        ...(notes !== undefined ? { notes: notes.read } : {}),
        ...(notes !== undefined || c.stopAfter !== undefined ? { onEvent } : {}),
        ...(c.stopAfter !== undefined ? { signal: stop.signal } : {}),
        ...(style ? { style } : {}),
        ...(c.compare !== undefined ? { compare: c.compare } : {}),
        ...(c.requirements !== undefined ? { requirements: c.requirements } : {}),
        ...(c.composition !== undefined ? { composition: c.composition } : {}),
        ...(c.scripts !== undefined ? { scripts: c.scripts } : {}),
        ...(c.chosenVersions !== undefined
          ? {
              chooseVersion: async () => {
                const next = answers.shift();
                if (next === undefined) throw new Error("chosenVersions ran out");
                return next;
              },
            }
          : {}),
        ...(c.planReviews !== undefined ? { reviewPlan: scriptedPlanReviews(c.planReviews) } : {}),
        painter: replayAdapter(ctx, "painter", c.painter ?? "scripted", cassette.painter),
        critic: replayAdapter(ctx, "critic", c.critic ?? "scripted", cassette.critic),
        ...(cassette.planner
          ? { planner: replayAdapter(ctx, "planner", "scripted", cassette.planner) }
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
      // Every case: the recorded calls add up to the usage, whatever the loop did.
      const fromCalls = usageOfCalls(record.calls ?? []);
      check(
        JSON.stringify(fromCalls) === JSON.stringify(record.usage),
        `calls add up to ${JSON.stringify(fromCalls)}, not the usage ${JSON.stringify(record.usage)}`,
      );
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
      check(answers.length === 0, `${answers.length} chosenVersions were never asked for`);
      if (e.bases) {
        const bases = record.iterations.map((it) => it.base ?? null);
        check(
          JSON.stringify(bases) === JSON.stringify(e.bases),
          `bases ${JSON.stringify(bases)} != ${JSON.stringify(e.bases)}`,
        );
      }
      if (e.pastEdges) {
        const edges = record.iterations.map((it) => [
          ...new Set(scriptReport(it.painting).flatMap((r) => Object.keys(r.past))),
        ]);
        check(
          JSON.stringify(edges) === JSON.stringify(e.pastEdges),
          `pastEdges ${JSON.stringify(edges)} != ${JSON.stringify(e.pastEdges)}`,
        );
      }
      if (e.requirements) {
        const ids = record.iterations.map(({ definition: d }) =>
          d === undefined ? "none" : "failed" in d ? "failed" : d.requirements.map((r) => r.id),
        );
        check(
          JSON.stringify(ids) === JSON.stringify(e.requirements),
          `requirements ${JSON.stringify(ids)} != ${JSON.stringify(e.requirements)}`,
        );
      }
      if (e.openFindingsLast) {
        const d = record.iterations.at(-1)?.definition;
        const ids = d === undefined || "failed" in d ? [] : d.findings.map((f) => f.id);
        check(
          JSON.stringify(ids) === JSON.stringify(e.openFindingsLast),
          `openFindings ${JSON.stringify(ids)} != ${JSON.stringify(e.openFindingsLast)}`,
        );
      }
      if (e.plannedFocus !== undefined)
        check(
          (record.plan?.focus !== undefined) === e.plannedFocus,
          `plannedFocus ${record.plan?.focus !== undefined} != ${e.plannedFocus}`,
        );
      if (e.plannedGaze) {
        const gaze = record.plan?.gaze ?? [];
        check(
          JSON.stringify(gaze) === JSON.stringify(e.plannedGaze),
          `plannedGaze ${JSON.stringify(gaze)} != ${JSON.stringify(e.plannedGaze)}`,
        );
      }
      if (e.aspectsLast) {
        const d = record.iterations.at(-1)?.definition;
        const found = d === undefined || "failed" in d ? [] : d.findings;
        const aspects = found.map((f) => f.aspect ?? null);
        check(
          JSON.stringify(aspects) === JSON.stringify(e.aspectsLast),
          `aspects ${JSON.stringify(aspects)} != ${JSON.stringify(e.aspectsLast)}`,
        );
      }
      if (e.gaze) {
        const gaze = record.iterations.map(
          (it) => it.critique.composition?.path.map((p) => p.what) ?? null,
        );
        check(
          JSON.stringify(gaze) === JSON.stringify(e.gaze),
          `gaze ${JSON.stringify(gaze)} != ${JSON.stringify(e.gaze)}`,
        );
      }
      if (e.finalIteration !== undefined)
        check(
          (record.finalIteration ?? null) === e.finalIteration,
          `finalIteration ${record.finalIteration ?? null} != ${e.finalIteration}`,
        );
      if (e.notesLast) {
        const texts = (record.iterations.at(-1)?.notes ?? []).flatMap((n) => n.text ?? []);
        check(
          JSON.stringify(texts) === JSON.stringify(e.notesLast),
          `notes ${JSON.stringify(texts)} != ${JSON.stringify(e.notesLast)}`,
        );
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
        const last = record.iterations.at(-1);
        const base = last === undefined ? undefined : baseOf(last);
        const before =
          record.iterations.find((it) => it.index === base)?.painting ?? start?.from.painting;
        const changed = last === undefined ? [] : changedLayers(before, last.painting);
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
    case "critic-probe":
      return probeCritics(c, ctx);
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
            const variant = `${liveCell(pair, condition)}#${rep}`;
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
                ...(pair.composition ? { composition: true } : {}),
                ...(pair.requirements ? { requirements: true } : {}),
                ...outDirOf(ctx, c.id, variant),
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
            saveCassette(ctx, c.id, variant, record.status, {
              ...(planner ? { planner } : {}),
              painter,
              critic,
            });
            const metrics: CaseResult["metrics"] = {
              ...sessionMetrics(record),
              ...revisionMetrics(record),
            };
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

/**
 * An inbox that hands each note over once, at the first read before the iteration it is meant for.
 * It follows the session's events to know which iteration comes next.
 */
function scriptedNotes(notes: (string | { text?: string; base?: number; before?: number })[]): {
  read: () => PersonNote[];
  onEvent: (event: SessionEvent) => void;
} {
  let next = 1;
  let waiting = notes.map((n, i) => {
    const { before = 0, ...note } = typeof n === "string" ? { text: n } : n;
    return { before, note: { ...note, at: `2026-01-01T00:00:${String(i).padStart(2, "0")}Z` } };
  });
  return {
    read: () => {
      const due = waiting.filter((w) => w.before <= next);
      waiting = waiting.filter((w) => w.before > next);
      return due.map((w) => w.note);
    },
    onEvent: (e) => {
      if (e.type === "iteration") next = e.iteration.index + 1;
    },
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
