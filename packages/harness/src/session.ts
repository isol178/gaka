import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { extractJson, type Layer, type Op, type Painting, validatePainting } from "@gaka/dsl";
import { registerFonts, renderPainting, textErrors, textReport } from "@gaka/renderer/node";
import { type Comparison, type ComparisonVote, parseVote, verdictOf } from "./compare.ts";
import { type Critique, parseCritique } from "./critique.ts";
import {
  addUsage,
  costUsd,
  estimateImageTokens,
  type ImageInput,
  type ModelAdapter,
  type ModelRequest,
  type ModelResponse,
  type Usage,
  ZERO_USAGE,
} from "./model/types.ts";
import type { PersonNote } from "./notes.ts";
import {
  type Box,
  type Observation,
  type ObservationCondition,
  observe,
  painterView,
  plannerViews,
} from "./observe.ts";
import { type Plan, parsePlan } from "./plan.ts";
import {
  cleanVerdict,
  MAX_PLAN_REVISIONS,
  type PlanReview,
  type PlanReviewRound,
  type PlanVerdict,
} from "./plan-review.ts";
import {
  COMPARE_SYSTEM,
  CRITIC_COMPOSITION_SYSTEM,
  CRITIC_SYSTEM,
  comparePrompt,
  criticPrompt,
  PAINTER_SCRIPT_SYSTEM,
  PAINTER_SYSTEM,
  PLANNER_COMPOSITION_SYSTEM,
  PLANNER_SYSTEM,
  type PlannerVersion,
  painterFirstPrompt,
  painterRevisePrompt,
  plannerPrompt,
  plannerRevisePrompt,
  REQUIREMENTS_SYSTEM,
  requirementsPrompt,
  retryPrompt,
} from "./prompts.ts";
import {
  type Agenda,
  checkErrors,
  type Definition,
  expectedChanges,
  type FailedDefinition,
  type Finding,
  numberOf,
  openFinding,
  parseDefinition,
  type Requirement,
  type Unsettled,
  unsettled,
  withPlainChecks,
} from "./requirements.ts";
import { baseOf, fixesOf, pickedBase, type Version, type VersionQuestion } from "./rewind.ts";
import { drawScripts, hasScripts, layerWithoutDrawn, scriptReport } from "./script/painting.ts";
import { partialPainting } from "./stream.ts";
import { type StyleMemo, withStyle, withStyleToJudge } from "./style.ts";
import {
  type CallPurpose,
  type CallRecord,
  modelRecord,
  type Role,
  type RunModels,
} from "./usage.ts";
import type { GakaVersion } from "./version.ts";

export interface SessionConfig {
  brief: string;
  canvas: Painting["canvas"];
  painter: ModelAdapter;
  critic: ModelAdapter;
  /**
   * Optional Planner (concept section 8). When set, it is called once before painting (and before
   * each revision with `requirements`); its plan
   * sets the first painting's layers (revisions may add more), guides the Painter's palette and gives the Critic its completion criteria.
   */
  planner?: ModelAdapter;
  /**
   * Ask the Planner before each revision to turn the findings into requirements (ADR 0006). It also
   * picks the version to paint from, unless a person did. Needs a planner. When the Planner gives no
   * usable answer, the Critic's fixes go to the Painter as they do without this.
   */
  requirements?: boolean;
  /**
   * Ask the Critic to say how the picture reads and to look at its composition. Left out for a
   * version the Critic does not see whole, since it could only guess.
   */
  composition?: boolean;
  /**
   * Let the Painter compute shapes with JavaScript, run in a sandbox (the script op, ADR 0008).
   * Always on when `from` has such shapes, or the Painter could not change them.
   */
  scripts?: boolean;
  maxIterations: number;
  /** Re-asks allowed per model call when the reply is not valid JSON for the schema. */
  maxRetries: number;
  observation: ObservationCondition;
  /** Image-token budget per call to the Critic or the Painter (concept section 10). */
  imageTokenBudget: number;
  /** When set, every iteration's DSL, render and critique is written here for rewind/inspection. */
  outDir?: string;
  /**
   * Called as the session moves along, so a terminal line, progress files or a live page can show
   * the painting while it is being made (roadmap item 2). A listener that throws is reported as a
   * process warning and ignored: a display bug must never end a run that is already being billed.
   */
  onEvent?: (event: SessionEvent) => void;
  /**
   * Limits for running unattended (roadmap item 3, おまかせモード). The spend is added up from
   * each adapter's profile pricing as the session runs.
   */
  limits?: SessionLimits;
  /**
   * Asked before the Painter carries out a large composition change (see isLargeChange). Resolve
   * true to go on, false to stop with status "declined". Without it, large changes go ahead and
   * are only recorded, which is how an unattended run behaves.
   */
  approve?: (change: LargeChange) => Promise<boolean>;
  /**
   * Start from an iteration of an earlier run instead of a blank canvas (roadmap item 4). The
   * Planner is not asked for a new plan: the layers of the earlier plan, if any, must still stay. `canvas` should be the
   * starting painting's canvas, so the same version always renders the same picture.
   */
  from?: StartFrom;
  /**
   * Notes a person sends while the run goes (roadmap item 5). Called before each revision; returns
   * the notes that arrived since the last call (see noteInbox). The person's notes come before the
   * Critic's fixes. Notes sent before the first painting wait for the first revision.
   */
  notes?: () => PersonNote[];
  /**
   * Ask the Critic whether each revision is better than the version it was painted from (two extra
   * calls per revision, see compare.ts). Needs a Critic that sees images. The answer never changes
   * the painting by itself; it only decides whether chooseVersion is asked.
   */
  compare?: boolean;
  /**
   * Asked when a revision came out worse than the version it was painted from: which version to
   * paint from next or, after the last one, which version is the finished painting. Resolve an
   * iteration number, or undefined to leave it open: the Planner then decides if it sets
   * requirements, and otherwise the newest version is used. Not asked when a note already
   * picked a version. Without it, as in an unattended run, the newest version is always used.
   */
  chooseVersion?: (question: VersionQuestion) => Promise<number | undefined>;
  /**
   * Stops the run at the next break between steps (docs/plans/web-ui.md, P3, D9): before the
   * plan, before each iteration, and before the Planner sets the next requirements. A call under
   * way is finished and kept; the run then ends with status "stopped" and saves its record as
   * usual. Ctrl+C on the terminal and the stop button of the pages both use it.
   */
  signal?: AbortSignal;
  /** The person's style memo (roadmap item 6). Every model gets it with every request. */
  style?: StyleMemo;
  /** Which Gaka is painting, to keep in the record. No model sees it. */
  gaka?: GakaVersion;
  /**
   * Shows the Planner's plan to a person before any painting (roadmap item 7, 計画の承認). They
   * approve it, turn it down (status "plan_rejected"), or ask for a change, which goes back to the
   * Planner for a new plan that is shown again. Only used with a planner and without `from`.
   */
  reviewPlan?: (plan: Plan, round: PlanReviewRound) => Promise<PlanVerdict>;
  /** Revisions allowed before the plan must be approved or turned down. Default MAX_PLAN_REVISIONS. */
  maxPlanRevisions?: number;
}

/** Where a branched run starts. */
export interface StartFrom {
  painting: Painting;
  /** That iteration's critique. Its fixes guide the first revision when there is no note. */
  critique?: Critique;
  /** A person's instruction for the first revision, used instead of the Critic's fixes. */
  note?: string;
  /** The earlier run's plan, so the planned layers still hold. */
  plan?: Plan;
  /** Requirements that version does not meet and findings put off, for the Planner. */
  unsettled?: Unsettled;
  /** The run and iteration this starts from, kept in the record so a recap can trace the line. */
  parent?: { run: string; iteration: number };
}

/** The run and iteration a branched run started from, with the person's note if there was one. */
export interface ParentRef {
  run: string;
  iteration: number;
  note?: string;
}

/**
 * Optional caps on how elaborate a painting may get, to keep replies (and their cost) small.
 * There are none by default.
 */
export interface SizeLimits {
  /** Layers in the painting. */
  maxLayers?: number;
  /** Ops across all layers. */
  maxOps?: number;
}

export interface SessionLimits extends SizeLimits {
  /** Stop before starting an iteration that is expected to take the spend past this, in USD. */
  budgetUsd?: number;
  /** Stop once the Critic scores the painting at least this, even if it does not call it done. */
  targetScore?: number;
}

/** A Critic's fixes that would change the composition a lot, so a person may want a say. */
export interface LargeChange {
  /** The iteration that would carry out the fixes. */
  iteration: number;
  fixes: Critique["fixes"];
  /** Why the change counts as large, in words for the person. */
  reasons: string[];
  /** What the change has to achieve, when the Planner set requirements; `fixes` then only lists the layers. */
  requirements?: Requirement[];
}

/** What happened at a large change, kept in the record and in the recap. */
export interface Decision extends LargeChange {
  approved: boolean;
  by: "person" | "auto";
}

/** What a session reports while it runs, in order: start, planning?, planned?, then per iteration painting, painted, iteration; end last. */
export type SessionEvent =
  | {
      type: "start";
      brief: string;
      maxIterations: number;
      observation: ObservationCondition;
      /** Set when the run branches from an earlier run's iteration. */
      parent?: ParentRef;
      /** The model of each role, with the price the spend is worked out at. */
      models: RunModels;
      /** The spending limit, when there is one. */
      budgetUsd?: number;
    }
  | { type: "planning" }
  | { type: "planned"; plan: Plan }
  /**
   * A model replied, and the reply was added to the usage. Sent before the reply is checked, so a
   * reply that is asked again counts too. `spentUsd` is the spend so far at the profile prices.
   */
  | { type: "usage"; call: CallRecord; spentUsd: number }
  /** A person approved, turned down or asked to change the plan. */
  | { type: "plan_review"; review: PlanReview }
  /** The Painter has been asked for iteration `iteration`. */
  | { type: "painting"; iteration: number }
  /**
   * More whole ops have arrived from a Painter that streams. `painting` is what they paint so far
   * (other layers as they were); it grows until the reply ends. Adapters that do not stream never
   * send this, and a page replays the finished painting instead.
   */
  | { type: "stroke"; iteration: number; painting: Painting; changed: string[]; ops: number }
  /** The Painter's reply is valid and rendered; the Critic is being asked next. */
  | { type: "painted"; iteration: number; painting: Painting; png: Buffer; changed: string[] }
  /** The iteration is finished and critiqued. */
  | { type: "iteration"; iteration: IterationRecord; png: Buffer; changed: string[] }
  /** A large composition change was approved or declined, by a person or automatically. */
  | { type: "decision"; decision: Decision }
  /** Notes from a person are going to the Painter for iteration `iteration`. */
  | { type: "notes"; iteration: number; notes: PersonNote[] }
  /** The Planner has been asked for the requirements of iteration `iteration`. */
  | { type: "defining"; iteration: number }
  /** The requirements iteration `iteration` is painted to meet, or why there are none. */
  | { type: "defined"; iteration: number; definition: Definition | FailedDefinition }
  /** Someone picked the version iteration `iteration` is painted from. */
  | { type: "base"; iteration: number; base: number; by: "person" | "planner" }
  /** A person asked for a version that does not exist; the request is ignored. */
  | { type: "base_missing"; iteration: number; base: number }
  /** No revision follows; a person is being asked which version is the finished painting. */
  | { type: "choosing_final" }
  /** The session is over; session.json is already written when an outDir is set. */
  | { type: "end"; record: SessionRecord; error?: string };

export type SessionStatus =
  | "done"
  | "max_iterations"
  /** The Critic's score reached limits.targetScore. */
  | "target_score"
  /** The next iteration would likely have gone past limits.budgetUsd. */
  | "budget"
  /** A person turned down a large composition change. */
  | "declined"
  /** A person turned down the plan before any painting. */
  | "plan_rejected"
  /** A person stopped the run between two steps (SessionConfig.signal). */
  | "stopped"
  | "invalid_output"
  | "refused"
  | "error";

export interface IterationRecord {
  index: number;
  painting: Painting;
  painterAttempts: number;
  criticAttempts: number;
  rejected: string[][];
  pixelHash: string;
  metrics: Record<string, unknown>;
  imagesShown: string[];
  imagesDropped: string[];
  critique: Critique;
  /** The version this one was painted from, when someone picked it. Absent: the one before it. */
  base?: number;
  /** Who picked `base`. */
  baseBy?: "person" | "planner";
  /** The requirements this version was painted to meet, or why the Planner gave none. */
  definition?: Definition | FailedDefinition;
  /** What this version leaves to later rounds. Absent when the Planner sets no requirements. */
  unsettled?: Unsettled;
  /** How this version compares with the one it was painted from. Absent when not compared. */
  comparison?: Comparison;
  /** Images the Painter was shown for this iteration. Absent when there were none. */
  painterImages?: string[];
  /** Images meant for a Painter that sees images, left out because they do not fit the budget. */
  painterImagesDropped?: string[];
  /** Notes from a person that the Painter got for this iteration. */
  notes?: PersonNote[];
}

export interface SessionRecord {
  brief: string;
  observation: ObservationCondition;
  status: SessionStatus;
  /** The Planner's output, when a planner was configured and it produced a valid plan. */
  plan?: Plan;
  /**
   * Calls the Planner needed for its first plan (1 = first reply was valid). 0 when no planner is
   * configured. Revisions a person asked for are in planReviews, not here.
   */
  plannerAttempts: number;
  /** The plans a person saw before painting and their answers, in order. Absent without a review. */
  planReviews?: PlanReview[];
  iterations: IterationRecord[];
  usage: { planner: Usage; painter: Usage; critic: Usage };
  /** Each role's model and its price at the time. Absent in records from before it was kept. */
  models?: RunModels;
  /**
   * Every reply, in the order it came back; per role they add up to `usage`. Absent in records
   * from before it was kept.
   */
  calls?: CallRecord[];
  finalPainting?: Painting;
  finalScore?: number;
  /** The version a person picked as finished, when they were asked. Absent: the last one. */
  finalIteration?: number;
  /** Set when limits were given: the limits, and what the run spent by the profile prices. */
  limits?: SessionLimits & { spentUsd: number };
  /** Large composition changes and whether they went ahead. Absent when there were none. */
  decisions?: Decision[];
  /** Set when the run started from an earlier run's iteration (gaka paint --from). */
  parent?: ParentRef;
  /** The style memo the run used, when there was one. */
  style?: StyleMemo;
  /** Which Gaka painted it. Absent in records from before it was kept. */
  gaka?: GakaVersion;
  /** Set when the Painter was offered the script op. */
  scripts?: true;
}

/** What the Planner decided before a revision. Empty when it was not asked. */
interface Prepared {
  definition?: Definition | FailedDefinition;
  /** The version it picked, when there was a choice. */
  base?: number;
  /** What a person asked for on the way to the version it left behind. */
  carried?: Finding[];
}

type Parsed<T> =
  | { ok: true; value: T }
  /**
   * `usable`: what to go on with if no later reply is better. `patched`: something asked for had to
   * be filled in, so a usable reply without that is better, also an earlier one.
   */
  | { ok: false; errors: string[]; usable?: T; patched?: boolean };

/**
 * Thrown when a session aborts on an unexpected error (network, provider, observer). Carries the
 * partial record so callers can still account for the spend and inspect finished iterations.
 */
export class SessionError extends Error {
  constructor(
    message: string,
    readonly record: SessionRecord,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "SessionError";
  }
}

/** Calls a model, re-asking with the validation errors until the reply parses or retries run out. */
async function callWithRetry<T>(
  model: ModelAdapter,
  req: ModelRequest,
  parse: (text: string) => Parsed<T> | Promise<Parsed<T>>,
  maxRetries: number,
  /** Called with what each reply used and its attempt number, before the reply is checked. */
  onUsage: (u: Usage, attempt: number) => void,
  /** Called with the reply so far while a streaming adapter sends it, and the attempt number. */
  onPartial?: (soFar: string, attempt: number) => void,
  /** Asked before each retry, with what the last reply used: whether the budget allows another. */
  canRetry: (last: Usage) => boolean = () => true,
): Promise<{
  value?: T;
  /** Why there is no value: the model refused, no reply was valid, or a retry would cost too much. */
  failed?: "refused" | "invalid_output" | "budget";
  attempts: number;
  rejected: string[][];
}> {
  const rejected: string[][] = [];
  let prompt = req.prompt;
  let usable: { value: T } | undefined;
  let patched = false;
  /** Without a valid reply, a usable one is still better than none. */
  const giveUp = (failed: "refused" | "invalid_output" | "budget", attempts: number) =>
    usable !== undefined ? { ...usable, attempts, rejected } : { failed, attempts, rejected };
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    let soFar = "";
    let res: ModelResponse;
    try {
      res = await model.complete({
        ...req,
        prompt,
        ...(onPartial !== undefined
          ? {
              onText: (delta: string) => {
                soFar += delta;
                onPartial(soFar, attempt);
              },
            }
          : {}),
      });
    } catch (err) {
      // Asking again was only for a better reply: a failed call must not cost the one in hand.
      if (usable === undefined) throw err;
      rejected.push([`the call failed: ${err instanceof Error ? err.message : String(err)}`]);
      return { ...usable, attempts: attempt, rejected };
    }
    onUsage(res.usage, attempt);
    if (res.stopReason === "refusal") return giveUp("refused", attempt);
    const parsed: Parsed<T> =
      res.stopReason === "max_tokens"
        ? {
            ok: false,
            errors: [
              "(root): reply was cut off at the output token limit; reply with more compact JSON",
            ],
          }
        : await parse(res.text);
    if (parsed.ok) return { value: parsed.value, attempts: attempt, rejected };
    rejected.push(parsed.errors);
    if (
      parsed.usable !== undefined &&
      (usable === undefined || patched || parsed.patched !== true)
    ) {
      usable = { value: parsed.usable };
      patched = parsed.patched === true;
    }
    if (attempt <= maxRetries && !canRetry(res.usage)) return giveUp("budget", attempt);
    prompt = retryPrompt(req.prompt, parsed.errors);
  }
  return giveUp("invalid_output", maxRetries + 1);
}

/** Every op of a painting, with the ones painted inside letters. */
const allOps = (p: Painting): Op[] =>
  p.layers.flatMap((l) =>
    l.ops.flatMap((o): Op[] => (o.op === "text" ? [o, ...(o.paint ?? [])] : [o])),
  );

const opCount = (p: Painting): number => allOps(p).length;

/**
 * The limits a change to `painting` is held to. A branch can start from a painting that is already
 * over the configured ones; it may stay as big as it is, but not grow.
 */
export function limitsInForce(size: SizeLimits = {}, painting?: Painting): SizeLimits {
  if (painting === undefined) return size;
  const { maxLayers, maxOps } = size;
  return {
    ...(maxLayers !== undefined ? { maxLayers: Math.max(maxLayers, painting.layers.length) } : {}),
    ...(maxOps !== undefined ? { maxOps: Math.max(maxOps, opCount(painting)) } : {}),
  };
}

/** Errors for a painting past the size limits in force. */
function sizeErrors(next: Painting, size: SizeLimits = {}, before?: Painting): string[] {
  const { maxLayers, maxOps } = limitsInForce(size, before);
  const errors: string[] = [];
  const check = (what: string, n: number, cap?: number) => {
    if (cap !== undefined && n > cap) errors.push(`/layers: ${n} ${what}; at most ${cap} allowed`);
  };
  check("layers", next.layers.length, maxLayers);
  check("ops across all layers", opCount(next), maxOps);
  return errors;
}

function parseFullPainting(
  canvas: Painting["canvas"],
  plan: Plan | undefined,
  size: SizeLimits | undefined,
  scripts: boolean,
) {
  return async (text: string): Promise<Parsed<Painting>> => {
    const json = extractJson(text);
    if (!json.ok) return { ok: false, errors: [json.error] };
    const { layers } = (json.value ?? {}) as { layers?: unknown };
    const reply = Array.isArray(layers)
      ? { ...(json.value as object), layers: layers.map(layerWithoutDrawn) }
      : json.value;
    const r = validatePainting(reply, { scripts: scripts ? "undrawn" : "none" });
    if (!r.ok) return { ok: false, errors: r.errors };
    if (plan !== undefined) {
      const want = plan.layers.map((l) => l.id);
      const got = r.painting.layers.map((l) => l.id);
      if (JSON.stringify(want) !== JSON.stringify(got)) {
        return {
          ok: false,
          errors: [
            `/layers: layer ids ${JSON.stringify(got)} must be ${JSON.stringify(want)}, as planned`,
          ],
        };
      }
    }
    const tooBig = sizeErrors(r.painting, size);
    if (tooBig.length > 0) return { ok: false, errors: tooBig };
    // The harness owns the canvas (size + seed) so runs stay reproducible and comparable.
    const painting = { ...r.painting, canvas };
    const badText = textErrors(painting);
    if (badText.length > 0) return { ok: false, errors: badText };
    return hasScripts(painting) ? drawScripts(painting) : { ok: true, value: painting };
  };
}

/** Layer-level full replacement (concept 7.1): more robust across models than diff patches. */
/** Ids of the layers that differ between two paintings (every layer when there is no previous one). */
export function changedLayers(prev: Painting | undefined, next: Painting): string[] {
  if (prev === undefined) return next.layers.map((l) => l.id);
  const before = new Map(prev.layers.map((l) => [l.id, JSON.stringify(l)]));
  return next.layers.filter((l) => before.get(l.id) !== JSON.stringify(l)).map((l) => l.id);
}

/** Whether layers that both paintings have changed places. */
export function reorderedLayers(prev: Painting | undefined, next: Painting): boolean {
  const ids = (p: Painting) => p.layers.map((l) => l.id);
  if (prev === undefined) return false;
  const [a, b] = [ids(prev), ids(next)];
  return !isDeepStrictEqual(
    a.filter((id) => b.includes(id)),
    b.filter((id) => a.includes(id)),
  );
}

/** Ids of the layers the next painting no longer has. */
export function removedLayers(prev: Painting | undefined, next: Painting): string[] {
  const ids = new Set(next.layers.map((l) => l.id));
  return (prev?.layers ?? []).map((l) => l.id).filter((id) => !ids.has(id));
}

/**
 * Whether the Critic's fixes would change the composition a lot: they touch two or more layers,
 * or name a layer the painting does not have yet. Returns the reasons, empty when the change is
 * small. Kept deliberately simple; the reasons are shown to the person who decides.
 */
export function isLargeChange(painting: Painting, fixes: Critique["fixes"]): string[] {
  const reasons: string[] = [];
  const layers = [...new Set(fixes.map((f) => f.layer))];
  if (layers.length >= 2)
    reasons.push(`${layers.length} 枚のレイヤーにまたがる修正（${layers.join(", ")}）`);
  const have = new Set(painting.layers.map((l) => l.id));
  const added = layers.filter((l) => !have.has(l));
  if (added.length > 0) reasons.push(`新しいレイヤーを足す修正（${added.join(", ")}）`);
  return reasons;
}

/** Adds a reply's usage to the record, for a role and a purpose: the one place usage is counted. */
type Charge = (
  role: Role,
  purpose: CallPurpose,
  iteration?: number,
) => (u: Usage, attempt: number) => void;

/** Spend so far in USD, from each role's profile pricing. */
function spentUsd(cfg: SessionConfig, usage: SessionRecord["usage"]): number {
  return (
    (cfg.planner ? costUsd(cfg.planner.profile, usage.planner) : 0) +
    costUsd(cfg.painter.profile, usage.painter) +
    costUsd(cfg.critic.profile, usage.critic)
  );
}

/**
 * Whether a role may try again after an unusable reply: not when another reply as costly as the
 * last one would take the spend past the budget. A first iteration has no such check before it.
 */
function retryWithinBudget(cfg: SessionConfig, record: SessionRecord, model: ModelAdapter) {
  return (last: Usage): boolean => {
    const budget = cfg.limits?.budgetUsd;
    return (
      budget === undefined || spentUsd(cfg, record.usage) + costUsd(model.profile, last) <= budget
    );
  };
}

export function replaceLayer(painting: Painting, layer: Layer): Painting {
  const idx = painting.layers.findIndex((l) => l.id === layer.id);
  const layers = [...painting.layers];
  if (idx >= 0) layers[idx] = layer;
  else layers.push(layer);
  return { ...painting, layers: layers as Painting["layers"] };
}

/**
 * The layers in a revision reply: {"layers": [...]}, or {"layer": {...}} for a single one.
 * Undefined when the reply has neither.
 */
export function replyLayers(value: unknown): unknown[] | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { layers, layer } = value as { layers?: unknown; layer?: unknown };
  if (Array.isArray(layers)) return layers;
  return layer === undefined ? undefined : [layer];
}

/**
 * Adds the regions a revision reply declares. Layers share regions, so an existing one must keep
 * its shape: changing it would alter layers the reply does not rewrite. Repeating it unchanged is
 * harmless. The shapes themselves are checked later, with the whole painting.
 */
export function addRegions(
  current: Painting,
  value: unknown,
): { ok: true; value: Painting } | { ok: false; errors: string[] } {
  const added = (value as { regions?: unknown } | null)?.regions;
  if (added === undefined) return { ok: true, value: current };
  if (typeof added !== "object" || added === null || Array.isArray(added)) {
    return { ok: false, errors: ["/regions: must be an object of new regions by name"] };
  }
  const have = current.regions ?? {};
  const errors = Object.entries(added)
    .filter(([name, r]) => Object.hasOwn(have, name) && !isDeepStrictEqual(have[name], r))
    .map(([name]) => `/regions/${name}: already exists and cannot change; use a new name`);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { ...current, regions: { ...have, ...added } } };
}

/**
 * Drops regions no layer paints in, so shapes a revision replaced do not pile up in the painting
 * (and in every later prompt). The picture is the same without them.
 */
export function dropUnusedRegions(painting: Painting): Painting {
  if (painting.regions === undefined) return painting;
  const used = new Set(allOps(painting).map((o) => ("region" in o ? o.region : undefined)));
  const regions = Object.fromEntries(
    Object.entries(painting.regions).filter(([name]) => used.has(name)),
  );
  return { ...painting, regions };
}

const isIdList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((id) => typeof id === "string");

/**
 * Takes out the layers a revision removes and puts the rest in its order (back to front). Layers
 * the order does not name stay in front, so a reply that is still arriving can be shown too.
 */
export function arrangeLayers(painting: Painting, value: unknown): Painting {
  const { remove, order } = (value ?? {}) as { remove?: unknown; order?: unknown };
  const gone = new Set(isIdList(remove) ? remove : []);
  const rank = new Map((isIdList(order) ? order : []).map((id, i) => [id, i]));
  const at = (l: Layer) => rank.get(l.id) ?? Number.MAX_SAFE_INTEGER;
  const layers = painting.layers.filter((l) => !gone.has(l.id));
  if (rank.size > 0) layers.sort((a, b) => at(a) - at(b));
  return { ...painting, layers: layers as unknown as Painting["layers"] };
}

/**
 * Rewrites the layer numbers in errors about the revised painting to those in the reply: the model
 * only knows the order it wrote its layers in, not where they ended up.
 */
function numberedAsInReply(errors: string[], painting: Painting, reply: unknown[]): string[] {
  return errors.map((e) =>
    e.replace(/^\/layers\/(\d+)/, (whole, n: string) => {
      const at = reply.indexOf(painting.layers[Number(n)]);
      return at < 0 ? whole : `/layers/${at}`;
    }),
  );
}

/**
 * The reply without the keys it leaves empty. The prompt shows every key, so some models send the
 * ones they do not need as null, or an empty "order"; that means the same as leaving them out.
 */
function withoutEmptyKeys(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const empty = (key: string, v: unknown) =>
    v === null || (key === "order" && Array.isArray(v) && v.length === 0);
  return Object.fromEntries(Object.entries(value).filter(([key, v]) => !empty(key, v)));
}

/** Applies a revision reply as a whole, or not at all: one bad part sends the whole reply back. */
function parseRevision(
  current: Painting,
  plan: Plan | undefined,
  size: SizeLimits | undefined,
  scripts: boolean,
) {
  return async (text: string): Promise<Parsed<Painting>> => {
    const json = extractJson(text);
    if (!json.ok) return { ok: false, errors: [json.error] };
    const reply = withoutEmptyKeys(json.value);
    const { remove = [], order } = (reply ?? {}) as { remove?: unknown; order?: unknown };
    const layers = (replyLayers(reply) ?? []).map(layerWithoutDrawn);
    if (!isIdList(remove)) return { ok: false, errors: ["/remove: must be a list of layer ids"] };
    if (order !== undefined && !isIdList(order))
      return { ok: false, errors: ["/order: must be a list of layer ids"] };
    if (
      layers.some((l) => typeof l !== "object" || l === null) ||
      (layers.length === 0 && remove.length === 0 && order === undefined)
    ) {
      return {
        ok: false,
        errors: ['(root): expected {"layers": [{...}]} with at least one layer'],
      };
    }
    const base = addRegions(current, reply);
    const errors: string[] = base.ok ? [] : [...base.errors];
    const seen = new Set<unknown>();
    layers.forEach((layer, i) => {
      const id = (layer as { id?: unknown }).id;
      if (seen.has(id)) errors.push(`/layers/${i}/id: ${JSON.stringify(id)} appears twice`);
      seen.add(id);
    });
    for (const id of remove) {
      if (seen.has(id)) errors.push(`/remove: '${id}' is also in "layers"`);
      else if (!current.layers.some((l) => l.id === id)) errors.push(`/remove: no layer '${id}'`);
      if (plan?.layers.some((l) => l.id === id))
        errors.push(`/remove: '${id}' is a planned layer and must stay; rewrite it instead`);
    }
    if (!base.ok || errors.length > 0) return { ok: false, errors };
    const next = arrangeLayers((layers as Layer[]).reduce(replaceLayer, base.value), reply);
    const r = validatePainting(next, { scripts: scripts ? "undrawn" : "none" });
    if (!r.ok) return { ok: false, errors: numberedAsInReply(r.errors, next, layers) };
    const ids = r.painting.layers.map((l) => l.id);
    if (order !== undefined && !isDeepStrictEqual(order, ids)) {
      errors.push(`/order: must list each of these layers once: ${JSON.stringify(ids)}`);
    }
    errors.push(
      ...sizeErrors(r.painting, size, current),
      ...numberedAsInReply(textErrors(next), next, layers),
    );
    if (errors.length > 0) return { ok: false, errors };
    const revised = dropUnusedRegions(r.painting);
    if (!hasScripts(revised)) return { ok: true, value: revised };
    const drawn = await drawScripts(revised);
    return drawn.ok
      ? drawn
      : { ok: false, errors: numberedAsInReply(drawn.errors, revised, layers) };
  };
}

/** Whether anyone will look at the composition: not when the Critic is shown no images at all. */
const looksAtComposition = (cfg: SessionConfig, record: SessionRecord): boolean =>
  cfg.composition === true && record.observation !== "numeric";

function parsePlanResult(size?: SizeLimits) {
  return (text: string): Parsed<Plan> => {
    const r = parsePlan(text);
    const plan = r.ok ? r.plan : r.usable;
    const n = plan?.layers.length ?? 0;
    if (size?.maxLayers !== undefined && n > size.maxLayers) {
      const tooMany = `/layers: ${n} layers; at most ${size.maxLayers} allowed`;
      return { ok: false, errors: [...(r.ok ? [] : r.errors), tooMany] };
    }
    return r.ok ? { ok: true, value: r.plan } : r;
  };
}

/**
 * Shows the plan to a person until they approve it (roadmap item 7). Returns the approved plan, or
 * undefined when they turned it down or the Planner failed on a revision; the record's status then
 * says why. Each revision is the Planner's full plan again, checked like the first one.
 */
async function reviewPlan(
  cfg: SessionConfig,
  planner: ModelAdapter,
  first: Plan,
  record: SessionRecord,
  emit: (event: SessionEvent) => void,
  charge: Charge,
): Promise<Plan | undefined> {
  const review = cfg.reviewPlan;
  if (review === undefined) return first;
  const maxRevisions = cfg.maxPlanRevisions ?? MAX_PLAN_REVISIONS;
  let plan = first;
  for (let round = 1; ; round++) {
    const revisionsLeft = Math.max(0, maxRevisions - (round - 1));
    const answer = cleanVerdict(await review(plan, { round, revisionsLeft }));
    // A stop asked for while the person was reading the plan ends the run before any painting,
    // whatever they answered, and the answer is not kept.
    if (cfg.signal?.aborted === true) {
      record.status = "stopped";
      return undefined;
    }
    const entry: PlanReview = {
      round,
      verdict: answer.verdict,
      ...(answer.verdict === "revise" ? { note: answer.note } : {}),
    };
    record.planReviews = [...(record.planReviews ?? []), entry];
    emit({ type: "plan_review", review: entry });
    if (answer.verdict === "approve") return plan;
    // A revision past the limit ends the run like a rejection, so a person is never kept asking.
    if (answer.verdict === "reject" || revisionsLeft === 0) {
      record.status = "plan_rejected";
      return undefined;
    }
    emit({ type: "planning" });
    const revised = await callWithRetry(
      planner,
      {
        system: looksAtComposition(cfg, record) ? PLANNER_COMPOSITION_SYSTEM : PLANNER_SYSTEM,
        prompt: withStyle(
          plannerRevisePrompt(cfg.brief, cfg.canvas, plan, answer.note, cfg.limits),
          cfg.style,
        ),
      },
      parsePlanResult(cfg.limits),
      cfg.maxRetries,
      charge("planner", "plan"),
      undefined,
      retryWithinBudget(cfg, record, planner),
    );
    if (revised.value === undefined) {
      record.status = revised.failed ?? "invalid_output";
      return undefined;
    }
    plan = revised.value;
    record.plan = plan;
    emit({ type: "planned", plan });
    if (cfg.outDir)
      writeFileSync(join(cfg.outDir, "plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
  }
}

/** The image of the whole painting among the Critic's images, if it was shown one. */
const overview = (obs: Observation): ImageInput | undefined =>
  obs.images.find((im) => im.label === "full" || im.label === "thumbnail");

/**
 * Asks the Critic which of two versions is better, once in each order. A refusal, an unusable reply
 * or a failed call gives the verdict "failed": the iteration is already painted and paid for, so a
 * comparison never ends the run. Undefined when both images do not fit the image-token budget.
 * The calls go one after the other: a recorded run keeps replies in the order they came back, and a
 * replay hands them out in the order they are asked for.
 */
async function compareVersions(
  cfg: SessionConfig,
  record: SessionRecord,
  previous: ImageInput,
  current: ImageInput,
  /** What a person asked for while the painting was being made. */
  requests: string[],
  /** Counts the usage of each reply as the comparison of this iteration. */
  onUsage: (u: Usage, attempt: number) => void,
): Promise<Comparison | undefined> {
  const cost = (im: ImageInput) => estimateImageTokens(cfg.critic.profile, im.png);
  if (cost(previous) + cost(current) > cfg.imageTokenBudget) return undefined;
  const ask = async (first: ComparisonVote["first"]): Promise<ComparisonVote> => {
    const shown = first === "previous" ? [previous, current] : [current, previous];
    const r = await callWithRetry(
      cfg.critic,
      {
        system: COMPARE_SYSTEM,
        prompt: withStyleToJudge(comparePrompt(cfg.brief, requests), cfg.style),
        images: shown,
      },
      parseVote(first),
      cfg.maxRetries,
      onUsage,
      undefined,
      retryWithinBudget(cfg, record, cfg.critic),
    );
    if (r.value !== undefined) return r.value;
    throw new Error(
      r.failed === "refused" ? "the model refused" : (r.rejected.at(-1)?.join("; ") ?? "no reply"),
    );
  };
  const votes: ComparisonVote[] = [];
  try {
    votes.push(await ask("previous"));
    votes.push(await ask("current"));
  } catch (err) {
    // One answer decides nothing, so the second question is not paid for when the first one fails.
    const error = err instanceof Error ? err.message : String(err);
    return { verdict: "failed", votes, error };
  }
  return { verdict: verdictOf(votes), votes };
}

/** The place of the first fix carried out that names one; not of those the Planner put off. */
function placeToCheck(base: Version | undefined, defined: Definition | undefined): Box | undefined {
  if (defined === undefined) return base?.critique?.fixes.find((f) => f.where)?.where;
  const adopted = new Set(
    defined.triage.filter((t) => t.decision === "adopt").map((t) => t.finding),
  );
  return defined.findings.find((f) => f.where !== undefined && adopted.has(f.id))?.where;
}

/** Reads a critique, without the parts that were not asked for: those would be guesses. */
function parseCritiqueResult(requirements: Requirement[], composition: boolean) {
  const asked = (critique: Critique): Critique => {
    const { checks, composition: reading, ...rest } = critique;
    return {
      ...(requirements.length > 0 && checks !== undefined ? { checks } : {}),
      ...(composition && reading !== undefined ? { composition: reading } : {}),
      ...rest,
    };
  };
  return (text: string): Parsed<Critique> => {
    const parsed = parseCritique(text);
    if (!parsed.ok) {
      if (parsed.usable === undefined) return parsed;
      // The painting is paid for: a faulty note on composition must not cost it.
      const usable = asked(parsed.usable);
      const missing = checkErrors(requirements, usable);
      return missing.length === 0
        ? { ...parsed, usable }
        : {
            ok: false,
            // Both at once, so one more reply can put everything right.
            errors: [...parsed.errors, ...missing],
            usable: withPlainChecks(requirements, usable),
            patched: true,
          };
    }
    const r = { critique: asked(parsed.critique) };
    const errors = checkErrors(requirements, r.critique);
    return errors.length > 0
      ? {
          ok: false,
          errors,
          usable: withPlainChecks(requirements, r.critique),
          patched: true,
        }
      : { ok: true, value: r.critique };
  };
}

export async function runSession(cfg: SessionConfig): Promise<SessionRecord> {
  const from = cfg.from;
  if (from !== undefined && from.critique === undefined && from.note === undefined) {
    throw new Error("runSession: from needs a critique or a note to say what to change first");
  }
  /** The Planner, when it sets requirements before each revision. */
  const analyst = cfg.requirements ? cfg.planner : undefined;
  if (cfg.requirements && analyst === undefined) {
    throw new Error("runSession: requirements needs a planner");
  }
  // A painting may get text at any time. Without the fonts that would throw after a paid reply.
  registerFonts();
  const models: RunModels = {
    ...(cfg.planner !== undefined ? { planner: modelRecord(cfg.planner.profile) } : {}),
    painter: modelRecord(cfg.painter.profile),
    critic: modelRecord(cfg.critic.profile),
  };
  const calls: CallRecord[] = [];
  const record: SessionRecord = {
    brief: cfg.brief,
    observation: cfg.critic.profile.vision ? cfg.observation : "numeric",
    status: "max_iterations",
    plannerAttempts: 0,
    iterations: [],
    usage: { planner: ZERO_USAGE, painter: ZERO_USAGE, critic: ZERO_USAGE },
    models,
    calls,
  };
  if (cfg.style !== undefined) record.style = cfg.style;
  if (cfg.gaka !== undefined) record.gaka = cfg.gaka;
  const scripts = cfg.scripts === true || (from !== undefined && hasScripts(from.painting));
  if (scripts) record.scripts = true;
  if (from?.parent !== undefined) {
    record.parent = { ...from.parent, ...(from.note !== undefined ? { note: from.note } : {}) };
  }
  if (cfg.outDir) mkdirSync(cfg.outDir, { recursive: true });
  const emit = (event: SessionEvent) => {
    if (cfg.onEvent === undefined) return;
    try {
      cfg.onEvent(event);
    } catch (err) {
      process.emitWarning(`gaka: session event listener failed: ${String(err)}`);
    }
  };
  const charge: Charge = (role, purpose, iteration) => (u, attempt) => {
    record.usage[role] = addUsage(record.usage[role], u);
    const call: CallRecord = {
      role,
      purpose,
      ...(iteration !== undefined ? { iteration } : {}),
      attempt,
      usage: u,
    };
    calls.push(call);
    emit({ type: "usage", call, spentUsd: spentUsd(cfg, record.usage) });
  };
  emit({
    type: "start",
    brief: cfg.brief,
    maxIterations: cfg.maxIterations,
    observation: record.observation,
    ...(record.parent !== undefined ? { parent: record.parent } : {}),
    models,
    ...(cfg.limits?.budgetUsd !== undefined ? { budgetUsd: cfg.limits.budgetUsd } : {}),
  });

  /** The newest painting, also when the Critic has not judged it yet. */
  let painting: Painting | undefined = from?.painting;
  /** Every version a revision can start from, by iteration number. */
  const versions = new Map<number, Version>();
  /** Notes read but not used yet; they go to the next revision. */
  let inbox: PersonNote[] = [];
  const readNotes = () => {
    inbox.push(...(cfg.notes?.() ?? []));
  };
  /** The version a person picked on the terminal for the next revision. */
  let answered: number | undefined;
  /** Asks a person about a revision that came out worse; undefined when there is no usable answer. */
  const askVersion = async (
    purpose: VersionQuestion["purpose"],
    worse: IterationRecord,
  ): Promise<number | undefined> => {
    const answer = await cfg.chooseVersion?.({
      purpose,
      iteration: worse.index,
      base: baseOf(worse),
      ...(analyst !== undefined && purpose === "revise" ? { planner: true } : {}),
      reasons: worse.comparison?.votes.map((v) => v.reason) ?? [],
      versions: [...versions.values()].map((v) => ({
        index: v.index,
        ...(v.critique !== undefined ? { score: v.critique.score } : {}),
      })),
    });
    return answer !== undefined && versions.has(answer) ? answer : undefined;
  };

  /** What the Planner decided for the next revision. */
  let prepared: Prepared = {};
  /** What a branch takes over from the run it started from. */
  const inherited: Unsettled = from?.unsettled ?? { deferred: [], open: [] };
  /** The highest number used for each kind of id, so none is used twice in a run. */
  const lastOf = (prefix: string, ids: string[]) =>
    Math.max(0, ...ids.filter((id) => id.startsWith(prefix)).map(numberOf));
  const inheritedIds = inherited.deferred.map((f) => f.id);
  let critics = lastOf("critic-", inheritedIds);
  let persons = lastOf("person-", inheritedIds);
  let requirementCount = lastOf(
    "r",
    inherited.open.map((o) => o.requirement.id),
  );
  /** Numbers the Critic's fixes, so each can be followed through the run. */
  const criticFindings = (fixes: Critique["fixes"]): Finding[] =>
    fixes.map(({ instruction, ...said }) => ({
      id: `critic-${++critics}`,
      by: "critic",
      text: instruction,
      ...said,
    }));

  let failure: unknown;
  let plan: Plan | undefined = from?.plan;
  if (plan !== undefined) record.plan = plan;
  try {
    // A branched run shows the Critic its starting point as the "before" image.
    if (from !== undefined) {
      const { png, pixelHash } = renderPainting(from.painting);
      const view =
        cfg.compare && cfg.critic.profile.vision
          ? overview(
              observe({
                png,
                condition: record.observation,
                criticProfile: cfg.critic.profile,
                imageTokenBudget: cfg.imageTokenBudget,
              }),
            )
          : undefined;
      versions.set(0, {
        index: 0,
        painting: from.painting,
        png,
        pixelHash,
        view,
        critique: from.critique,
        note: from.note,
        requests: [],
        findings:
          from.note !== undefined
            ? [{ id: `person-${++persons}`, by: "person", text: from.note }]
            : criticFindings(from.critique?.fixes ?? []),
        asked: [],
        unsettled: inherited,
      });
    }
    const stopped = () => {
      if (cfg.signal?.aborted !== true) return false;
      record.status = "stopped";
      return true;
    };
    if (cfg.planner !== undefined && from === undefined && !stopped()) {
      emit({ type: "planning" });
      const planned = await callWithRetry(
        cfg.planner,
        {
          system: looksAtComposition(cfg, record) ? PLANNER_COMPOSITION_SYSTEM : PLANNER_SYSTEM,
          prompt: withStyle(plannerPrompt(cfg.brief, cfg.canvas, cfg.limits), cfg.style),
        },
        parsePlanResult(cfg.limits),
        cfg.maxRetries,
        charge("planner", "plan"),
        undefined,
        retryWithinBudget(cfg, record, cfg.planner),
      );
      record.plannerAttempts = planned.attempts;
      if (planned.value === undefined) record.status = planned.failed ?? "invalid_output";
      else {
        plan = planned.value;
        record.plan = plan;
        emit({ type: "planned", plan });
        if (cfg.outDir)
          writeFileSync(join(cfg.outDir, "plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
      }
      if (plan !== undefined && cfg.reviewPlan !== undefined) {
        plan = await reviewPlan(cfg, cfg.planner, plan, record, emit, charge);
      }
    }
    // A planner that refused or never produced a valid plan, or a plan the person turned down,
    // ends the session before any painting.
    const iterations =
      cfg.planner !== undefined && from === undefined && plan === undefined ? 0 : cfg.maxIterations;
    let costliestIteration = 0;
    /** The same without the Planner's part, which is already paid when the Painter is next. */
    let costliestPainting = 0;
    const budget = cfg.limits?.budgetUsd;
    /** Spend when the iteration being worked on began, the Planner's part of it included. */
    let spentBefore = spentUsd(cfg, record.usage);
    // Stop before an iteration that would likely go past the budget. The estimate is the
    // costliest iteration so far (nothing is known before the first one).
    const overBudget = () => budget !== undefined && spentBefore + costliestIteration > budget;

    /** The notes for the next revision, as findings. */
    const newRequests = (notes: PersonNote[]): Finding[] =>
      notes
        .flatMap((n) => n.text ?? [])
        .map((text, n) => ({ id: `person-${persons + n + 1}`, by: "person", text }));
    /** Everything the Planner has to decide on if the next version is painted from this one. */
    const agendaOf = (v: Version, carried: Finding[] = []): Agenda => ({
      open: v.unsettled.open,
      findings: [
        ...v.unsettled.open.map(openFinding),
        ...v.unsettled.deferred,
        ...v.findings,
        ...carried,
        ...newRequests(inbox),
      ],
    });
    /** Asks the Planner for the requirements of the version after `newest`. */
    const define = async (
      planner: ModelAdapter,
      newest: number,
      byPerson: number | undefined,
    ): Promise<Prepared | "budget"> => {
      const current = versions.get(byPerson ?? newest);
      if (current === undefined) return {};
      const it = record.iterations.find((x) => x.index === current.index);
      // The version before is offered unless a person chose, or the Critic found this one better.
      const previous =
        byPerson === undefined && it !== undefined && it.comparison?.verdict !== "better"
          ? versions.get(baseOf(it))
          : undefined;
      const agenda = {
        current: agendaOf(current),
        // Unlike a person, the Planner cannot repeat what was asked for on the way to the version
        // it leaves behind, so that comes along.
        ...(previous !== undefined ? { previous: agendaOf(previous, current.asked) } : {}),
      };
      const offered = [
        { key: "current" as const, v: current, findings: agenda.current.findings },
        ...(previous !== undefined
          ? [
              {
                key: "previous" as const,
                v: previous,
                findings: agenda.previous?.findings ?? [],
              },
            ]
          : []),
      ];
      const images = plannerViews(
        offered.map(({ key, v }) => ({ label: key, png: v.png })),
        planner.profile,
        cfg.imageTokenBudget,
      );
      emit({ type: "defining", iteration: newest + 1 });
      let replies = 0;
      const chargeDefinition = charge("planner", "requirements", newest + 1);
      const ask = callWithRetry(
        planner,
        {
          system: REQUIREMENTS_SYSTEM,
          prompt: withStyle(
            requirementsPrompt({
              brief: cfg.brief,
              plan,
              iteration: newest + 1,
              maxIterations: cfg.maxIterations,
              versions: offered.map(
                ({ key, v, findings }): PlannerVersion => ({
                  key,
                  score: v.critique?.score,
                  layers: v.painting.layers.map((l) => l.id),
                  changed: v.changed,
                  metrics: v.metrics,
                  composition: v.critique?.composition,
                  findings,
                }),
              ),
              pickedByPerson: byPerson !== undefined,
              comparison: it?.comparison && {
                verdict: it.comparison.verdict,
                reasons: it.comparison.votes.map((v) => v.reason),
              },
              checked: (it?.critique.checks ?? []).flatMap(({ id, result, evidence }) => {
                const made = it?.definition;
                const requirement =
                  made && !("failed" in made)
                    ? made.requirements.find((r) => r.id === id)
                    : undefined;
                return requirement === undefined ? [] : [{ requirement, result, evidence }];
              }),
              requests: current.requests,
              size: limitsInForce(cfg.limits, current.painting),
              imageLabels: images.map((im) => im.label),
            }),
            cfg.style,
          ),
          ...(images.length > 0 ? { images } : {}),
        },
        parseDefinition({ ...agenda, lastNumber: requirementCount }),
        cfg.maxRetries,
        (u, attempt) => {
          replies++;
          chargeDefinition(u, attempt);
        },
        undefined,
        retryWithinBudget(cfg, record, planner),
      );
      let reply: Awaited<typeof ask>;
      try {
        reply = await ask;
      } catch (err) {
        // A provider that is down for the Planner must not end a run that can go on without it.
        const error = err instanceof Error ? err.message : String(err);
        return { definition: { failed: "error", error, attempts: replies + 1, rejected: [] } };
      }
      if (reply.failed === "budget") return "budget";
      const { attempts, rejected } = reply;
      if (reply.value === undefined)
        return { definition: { failed: reply.failed ?? "invalid_output", attempts, rejected } };
      const { base, ...definition } = reply.value;
      return {
        definition: { ...definition, attempts, rejected },
        // Recorded only when there was a choice.
        ...(previous !== undefined
          ? { base: base === "previous" ? previous.index : current.index }
          : {}),
        ...(base === "previous" ? { carried: current.asked } : {}),
      };
    };
    /**
     * Settles what the version after `newest` is painted from and what it has to achieve, asking the
     * people and the Planner concerned. False when the run stops here; the status then says why.
     *
     * The version comes before the fixes, so a person is never asked about fixes that will not be
     * carried out. A note may pick another version while a question is open, so the notes are read
     * again after each one, until nothing changes.
     */
    const prepare = async (newest: number): Promise<boolean> => {
      const settled = () => {
        readNotes();
        return pickedBase(inbox, (n) => versions.has(n)).base ?? answered;
      };
      let next = settled();
      const last = record.iterations.at(-1);
      if (
        next === undefined &&
        last?.comparison?.verdict === "worse" &&
        cfg.chooseVersion !== undefined &&
        !overBudget()
      ) {
        answered = await askVersion("revise", last);
        // A stop asked for while the person was deciding comes first.
        if (stopped()) return false;
        next = settled();
      }
      /** What the last call for this revision cost, to judge whether another one fits. */
      let lastCall: number | undefined;
      const fits = (more: number) =>
        budget === undefined || spentUsd(cfg, record.usage) + more <= budget;
      for (;;) {
        // Asking the Planner again is paid for: not after a stop.
        if (stopped()) return false;
        const seen = inbox.length;
        if (analyst !== undefined) {
          // Asked again only because a person sent something new; that is paid for too.
          const before = spentUsd(cfg, record.usage);
          const made =
            overBudget() || (lastCall !== undefined && !fits(lastCall + costliestPainting))
              ? "budget"
              : await define(analyst, newest, next);
          lastCall = spentUsd(cfg, record.usage) - before;
          // The Planner is paid now: check that the painting it prepared still fits.
          if (made === "budget" || !fits(costliestPainting)) {
            record.status = "budget";
            return false;
          }
          prepared = made;
          next = settled();
          if (inbox.length !== seen) continue;
          if (made.definition !== undefined)
            emit({ type: "defined", iteration: newest + 1, definition: made.definition });
        }
        const start = versions.get(next ?? prepared.base ?? newest);
        if (start === undefined) return true;
        const { definition } = prepared;
        const requirements =
          definition !== undefined && !("failed" in definition)
            ? definition.requirements
            : undefined;
        const fixes = requirements !== undefined ? expectedChanges(requirements) : fixesOf(start);
        const reasons = isLargeChange(start.painting, fixes);
        if (reasons.length === 0) return true;
        const change: LargeChange = {
          iteration: newest + 1,
          fixes,
          reasons,
          ...(requirements !== undefined ? { requirements } : {}),
        };
        const approved = cfg.approve === undefined ? true : await cfg.approve(change);
        // A stop asked for while the person was deciding ends the run whatever they answered.
        if (stopped()) return false;
        if (cfg.approve !== undefined) next = settled();
        // A yes was about something that is no longer next: ask about what is. A no stops the run
        // whichever version was picked.
        const moved =
          analyst !== undefined ? inbox.length !== seen : (next ?? newest) !== start.index;
        if (approved && moved) continue;
        const decision: Decision = {
          ...change,
          approved,
          by: cfg.approve === undefined ? "auto" : "person",
        };
        record.decisions = [...(record.decisions ?? []), decision];
        emit({ type: "decision", decision });
        if (!approved) record.status = "declined";
        return approved;
      }
    };
    // A branch has something to revise right away.
    const ready = analyst === undefined || from === undefined || (await prepare(0));
    for (let i = 1; ready && record.status !== "stopped" && i <= iterations; i++) {
      if (stopped()) break;
      if (overBudget()) {
        record.status = "budget";
        break;
      }
      const spentOnPlanning = spentUsd(cfg, record.usage) - spentBefore;
      // Notes a person sent while the run goes; read only once there is a painting to revise.
      // Before later revisions they were read at the end of the last iteration.
      if (i === 1 && versions.size > 0 && analyst === undefined) readNotes();
      const taken = inbox;
      inbox = [];
      if (taken.length > 0) emit({ type: "notes", iteration: i, notes: taken });
      // The version this iteration starts from. A note can arrive while a question is open on the
      // terminal, so it is the later word of the two.
      const wanted = pickedBase(taken, (n) => versions.has(n));
      if (wanted.missing !== undefined)
        emit({ type: "base_missing", iteration: i, base: wanted.missing });
      const byPerson = wanted.base ?? answered;
      answered = undefined;
      const { definition, base: byPlanner, carried = [] } = prepared;
      prepared = {};
      const picked =
        byPerson !== undefined
          ? { base: byPerson, baseBy: "person" as const }
          : byPlanner !== undefined
            ? { base: byPlanner, baseBy: "planner" as const }
            : undefined;
      if (picked !== undefined)
        emit({ type: "base", iteration: i, base: picked.base, by: picked.baseBy });
      const defined =
        definition !== undefined && !("failed" in definition) ? definition : undefined;
      const requirements = defined?.requirements ?? [];
      const base = versions.get(picked?.base ?? i - 1);
      const notes = [
        ...(base?.note !== undefined ? [base.note] : []),
        ...carried.map((f) => f.text),
        ...taken.flatMap((n) => (n.text === undefined ? [] : [n.text])),
      ];
      const requests = [...(base?.requests ?? []), ...notes];
      const view =
        base !== undefined ? painterView(base.png, cfg.painter.profile, cfg.imageTokenBudget) : [];
      const painterReq: ModelRequest = {
        system: scripts ? PAINTER_SCRIPT_SYSTEM : PAINTER_SYSTEM,
        prompt: withStyle(
          base === undefined
            ? painterFirstPrompt(cfg.brief, cfg.canvas, plan, cfg.limits)
            : painterRevisePrompt(
                cfg.brief,
                base.painting,
                // A branch's --note replaces the Critic's fixes; notes sent mid-run come first
                // but the fixes still go along.
                fixesOf(base),
                plan,
                notes,
                limitsInForce(cfg.limits, base.painting),
                view.length > 0,
                defined,
              ),
          cfg.style,
        ),
        ...(view.length > 0 ? { images: view } : {}),
      };
      emit({ type: "painting", iteration: i });
      // Streamed previews: only when someone listens, and only when more whole ops have arrived.
      let shownOps = 0;
      let shownAttempt = 0;
      const onPartial =
        cfg.onEvent === undefined
          ? undefined
          : (soFar: string, attempt: number) => {
              if (attempt !== shownAttempt) {
                shownAttempt = attempt;
                shownOps = 0;
              }
              const partial = partialPainting(soFar, cfg.canvas, base?.painting, scripts);
              if (partial === undefined || partial.ops <= shownOps) return;
              shownOps = partial.ops;
              emit({ type: "stroke", iteration: i, ...partial });
            };
      const painted = await callWithRetry(
        cfg.painter,
        painterReq,
        base === undefined
          ? parseFullPainting(cfg.canvas, plan, cfg.limits, scripts)
          : parseRevision(base.painting, plan, cfg.limits, scripts),
        cfg.maxRetries,
        charge("painter", "paint", i),
        onPartial,
        retryWithinBudget(cfg, record, cfg.painter),
      );
      if (painted.value === undefined) {
        record.status = painted.failed ?? "invalid_output";
        break;
      }
      const changed = changedLayers(base?.painting, painted.value);
      painting = painted.value;

      const rendered = renderPainting(painting);
      emit({ type: "painted", iteration: i, painting, png: rendered.png, changed });
      const obs = observe({
        png: rendered.png,
        previousPng: base?.png,
        // The Critic's focus was for its own fixes; a person's note may be about another place.
        // Without one, the most important fix this version was to carry out shows how that went.
        focus:
          notes.length > 0 ? undefined : (base?.critique?.focus ?? placeToCheck(base, defined)),
        condition: record.observation,
        criticProfile: cfg.critic.profile,
        imageTokenBudget: cfg.imageTokenBudget,
        tones: looksAtComposition(cfg, record),
      });
      const texts = textReport(painting);
      if (texts.length > 0) obs.metrics.text = texts;
      const extents = scriptReport(painting);
      if (extents.length > 0) obs.metrics.scripts = extents;

      const currentView = overview(obs);
      const askComposition = looksAtComposition(cfg, record) && currentView !== undefined;
      const criticReq: ModelRequest = {
        system: askComposition ? CRITIC_COMPOSITION_SYSTEM : CRITIC_SYSTEM,
        prompt: withStyleToJudge(
          criticPrompt({
            brief: cfg.brief,
            painting,
            metrics: obs.metrics,
            imageLabels: obs.images.map((im) => im.label),
            iteration: i,
            maxIterations: cfg.maxIterations,
            size: limitsInForce(cfg.limits, painting),
            plan,
            requests,
            requirements,
            composition: askComposition,
          }),
          cfg.style,
        ),
        images: obs.images,
      };
      const critiqued = await callWithRetry(
        cfg.critic,
        criticReq,
        parseCritiqueResult(requirements, askComposition),
        cfg.maxRetries,
        charge("critic", "critique", i),
        undefined,
        retryWithinBudget(cfg, record, cfg.critic),
      );
      if (critiqued.value === undefined) {
        record.status = critiqued.failed ?? "invalid_output";
        break;
      }

      const comparison: Comparison | undefined =
        cfg.compare && base?.view !== undefined && currentView !== undefined
          ? rendered.pixelHash === base.pixelHash
            ? { verdict: "tie", votes: [] }
            : await compareVersions(
                cfg,
                record,
                base.view,
                currentView,
                requests,
                charge("critic", "compare", i),
              )
          : undefined;

      const critique = critiqued.value;
      const asked = [...carried, ...newRequests(taken)];
      const left: Unsettled =
        defined !== undefined
          ? unsettled(defined, critique.checks ?? [], base?.unsettled.open ?? [])
          : {
              // Without requirements what was open stays open, and what a person asked for still
              // has to become one.
              deferred: [
                ...(base?.unsettled.deferred ?? []),
                ...(base?.findings.filter((f) => f.by === "person") ?? []),
                ...asked,
              ],
              open: base?.unsettled.open ?? [],
            };
      const iteration: IterationRecord = {
        index: i,
        painting,
        painterAttempts: painted.attempts,
        criticAttempts: critiqued.attempts,
        rejected: [...painted.rejected, ...critiqued.rejected],
        pixelHash: rendered.pixelHash,
        metrics: obs.metrics,
        imagesShown: obs.images.map((im) => im.label),
        imagesDropped: obs.dropped,
        critique,
        ...(picked ?? {}),
        ...(definition !== undefined ? { definition } : {}),
        ...(analyst !== undefined ? { unsettled: left } : {}),
        ...(comparison !== undefined ? { comparison } : {}),
        ...(view.length > 0 ? { painterImages: view.map((im) => im.label) } : {}),
        ...(base !== undefined && view.length === 0 && cfg.painter.profile.vision
          ? { painterImagesDropped: ["current"] }
          : {}),
        ...(taken.length > 0 ? { notes: taken } : {}),
      };
      record.iterations.push(iteration);
      if (cfg.outDir) {
        const stem = join(cfg.outDir, `iter-${String(i).padStart(2, "0")}`);
        writeFileSync(`${stem}.png`, rendered.png);
        writeFileSync(`${stem}.json`, `${JSON.stringify(iteration, null, 2)}\n`);
      }
      emit({ type: "iteration", iteration, png: rendered.png, changed });

      persons += taken.filter((n) => n.text !== undefined).length;
      requirementCount = Math.max(requirementCount, ...requirements.map((r) => numberOf(r.id)));
      versions.set(i, {
        index: i,
        painting,
        png: rendered.png,
        pixelHash: rendered.pixelHash,
        view: currentView,
        critique,
        requests,
        metrics: obs.metrics,
        changed,
        findings: criticFindings(critique.fixes),
        asked,
        unsettled: left,
      });
      const spentNow = spentUsd(cfg, record.usage);
      costliestIteration = Math.max(costliestIteration, spentNow - spentBefore);
      costliestPainting = Math.max(costliestPainting, spentNow - spentBefore - spentOnPlanning);
      spentBefore = spentNow;
      if (critique.done) {
        record.status = "done";
        break;
      }
      const target = cfg.limits?.targetScore;
      if (target !== undefined && critique.score >= target) {
        record.status = "target_score";
        break;
      }
      if (i < iterations && (stopped() || !(await prepare(i)))) break;
    }
  } catch (err) {
    failure = err;
    record.status = "error";
  }

  if (cfg.limits !== undefined) {
    record.limits = { ...cfg.limits, spentUsd: Number(spentUsd(cfg, record.usage).toFixed(6)) };
  }
  if (painting !== undefined) record.finalPainting = painting;
  const last = record.iterations.at(-1);
  if (last) record.finalScore = last.critique.score;
  const save = () => {
    if (cfg.outDir)
      writeFileSync(join(cfg.outDir, "session.json"), `${JSON.stringify(record, null, 2)}\n`);
  };
  // Saved before the question too: a person may close the terminal instead of answering.
  save();
  if (
    last?.comparison?.verdict === "worse" &&
    last.painting === painting &&
    failure === undefined &&
    cfg.chooseVersion !== undefined
  ) {
    emit({ type: "choosing_final" });
    try {
      const final = versions.get((await askVersion("final", last)) ?? -1);
      if (final !== undefined) {
        record.finalIteration = final.index;
        record.finalPainting = final.painting;
        if (final.critique !== undefined) record.finalScore = final.critique.score;
        else delete record.finalScore;
        save();
      }
    } catch (err) {
      // The painting is finished and paid for: without an answer the last version stands.
      process.emitWarning(`gaka: no answer about the finished version: ${String(err)}`);
    }
  }
  const msg =
    failure === undefined
      ? undefined
      : failure instanceof Error
        ? failure.message
        : String(failure);
  emit({ type: "end", record, ...(msg !== undefined ? { error: msg } : {}) });
  if (msg !== undefined) {
    throw new SessionError(msg, record, { cause: failure });
  }
  return record;
}
