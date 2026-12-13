import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extractJson, type Layer, type Painting, validatePainting } from "@gaka/dsl";
import { renderPainting } from "@gaka/renderer/node";
import { type Critique, parseCritique } from "./critique.ts";
import {
  addUsage,
  type ModelAdapter,
  type ModelRequest,
  type Usage,
  ZERO_USAGE,
} from "./model/types.ts";
import { type ObservationCondition, observe } from "./observe.ts";
import { type Plan, parsePlan } from "./plan.ts";
import {
  CRITIC_SYSTEM,
  criticPrompt,
  PAINTER_SYSTEM,
  PLANNER_SYSTEM,
  painterFirstPrompt,
  painterRevisePrompt,
  plannerPrompt,
  retryPrompt,
} from "./prompts.ts";
import { partialPainting } from "./stream.ts";

export interface SessionConfig {
  brief: string;
  canvas: Painting["canvas"];
  painter: ModelAdapter;
  critic: ModelAdapter;
  /**
   * Optional Planner (concept section 8). When set, it is called once before painting; its plan
   * fixes the layer ids, guides the Painter's palette and gives the Critic its completion criteria.
   */
  planner?: ModelAdapter;
  maxIterations: number;
  /** Re-asks allowed per model call when the reply is not valid JSON for the schema. */
  maxRetries: number;
  observation: ObservationCondition;
  /** Image-token budget per critic call (concept section 10). */
  imageTokenBudget: number;
  /** When set, every iteration's DSL, render and critique is written here for rewind/inspection. */
  outDir?: string;
  /**
   * Called as the session moves along, so a terminal line, progress files or a live page can show
   * the painting while it is being made (roadmap item 2). A listener that throws is reported as a
   * process warning and ignored: a display bug must never end a run that is already being billed.
   */
  onEvent?: (event: SessionEvent) => void;
}

/** What a session reports while it runs, in order: start, planning?, planned?, then per iteration painting, painted, iteration; end last. */
export type SessionEvent =
  | { type: "start"; brief: string; maxIterations: number; observation: ObservationCondition }
  | { type: "planning" }
  | { type: "planned"; plan: Plan }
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
  /** The session is over; session.json is already written when an outDir is set. */
  | { type: "end"; record: SessionRecord; error?: string };

export type SessionStatus = "done" | "max_iterations" | "invalid_output" | "refused" | "error";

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
}

export interface SessionRecord {
  brief: string;
  observation: ObservationCondition;
  status: SessionStatus;
  /** The Planner's output, when a planner was configured and it produced a valid plan. */
  plan?: Plan;
  /** Calls the Planner needed (1 = first reply was valid). 0 when no planner is configured. */
  plannerAttempts: number;
  iterations: IterationRecord[];
  usage: { planner: Usage; painter: Usage; critic: Usage };
  finalPainting?: Painting;
  finalScore?: number;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; errors: string[] };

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
  parse: (text: string) => Parsed<T>,
  maxRetries: number,
  onUsage: (u: Usage) => void,
  /** Called with the reply so far while a streaming adapter sends it, and the attempt number. */
  onPartial?: (soFar: string, attempt: number) => void,
): Promise<{ value?: T; refused?: true; attempts: number; rejected: string[][] }> {
  const rejected: string[][] = [];
  let prompt = req.prompt;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    let soFar = "";
    const res = await model.complete({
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
    onUsage(res.usage);
    if (res.stopReason === "refusal") return { refused: true, attempts: attempt, rejected };
    const parsed: Parsed<T> =
      res.stopReason === "max_tokens"
        ? {
            ok: false,
            errors: [
              "(root): reply was cut off at the output token limit; reply with more compact JSON",
            ],
          }
        : parse(res.text);
    if (parsed.ok) return { value: parsed.value, attempts: attempt, rejected };
    rejected.push(parsed.errors);
    prompt = retryPrompt(req.prompt, parsed.errors);
  }
  return { attempts: maxRetries + 1, rejected };
}

function parseFullPainting(canvas: Painting["canvas"], plan?: Plan) {
  return (text: string): Parsed<Painting> => {
    const json = extractJson(text);
    if (!json.ok) return { ok: false, errors: [json.error] };
    const r = validatePainting(json.value);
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
    // The harness owns the canvas (size + seed) so runs stay reproducible and comparable.
    return { ok: true, value: { ...r.painting, canvas } };
  };
}

/** Layer-level full replacement (concept 7.1): more robust across models than diff patches. */
/** Ids of the layers that differ between two paintings (every layer when there is no previous one). */
export function changedLayers(prev: Painting | undefined, next: Painting): string[] {
  if (prev === undefined) return next.layers.map((l) => l.id);
  const before = new Map(prev.layers.map((l) => [l.id, JSON.stringify(l)]));
  return next.layers.filter((l) => before.get(l.id) !== JSON.stringify(l)).map((l) => l.id);
}

export function replaceLayer(painting: Painting, layer: Layer): Painting {
  const idx = painting.layers.findIndex((l) => l.id === layer.id);
  const layers = [...painting.layers];
  if (idx >= 0) layers[idx] = layer;
  else layers.push(layer);
  return { ...painting, layers: layers as Painting["layers"] };
}

function parseLayerReplacement(current: Painting, plan?: Plan) {
  return (text: string): Parsed<Painting> => {
    const json = extractJson(text);
    if (!json.ok) return { ok: false, errors: [json.error] };
    const layer = (json.value as { layer?: unknown } | null)?.layer;
    if (typeof layer !== "object" || layer === null) {
      return { ok: false, errors: ['(root): expected {"layer": {...}}'] };
    }
    const id = (layer as { id?: unknown }).id;
    if (plan !== undefined && !plan.layers.some((l) => l.id === id)) {
      const ids = plan.layers.map((l) => l.id);
      return {
        ok: false,
        errors: [
          `/layer/id: ${JSON.stringify(id)} is not a planned layer; use one of ${JSON.stringify(ids)}`,
        ],
      };
    }
    const r = validatePainting(replaceLayer(current, layer as Layer));
    return r.ok ? { ok: true, value: r.painting } : { ok: false, errors: r.errors };
  };
}

function parsePlanResult(text: string): Parsed<Plan> {
  const r = parsePlan(text);
  return r.ok ? { ok: true, value: r.plan } : r;
}

function parseCritiqueResult(text: string): Parsed<Critique> {
  const r = parseCritique(text);
  return r.ok ? { ok: true, value: r.critique } : r;
}

export async function runSession(cfg: SessionConfig): Promise<SessionRecord> {
  const record: SessionRecord = {
    brief: cfg.brief,
    observation: cfg.critic.profile.vision ? cfg.observation : "numeric",
    status: "max_iterations",
    plannerAttempts: 0,
    iterations: [],
    usage: { planner: ZERO_USAGE, painter: ZERO_USAGE, critic: ZERO_USAGE },
  };
  if (cfg.outDir) mkdirSync(cfg.outDir, { recursive: true });
  const emit = (event: SessionEvent) => {
    if (cfg.onEvent === undefined) return;
    try {
      cfg.onEvent(event);
    } catch (err) {
      process.emitWarning(`gaka: session event listener failed: ${String(err)}`);
    }
  };
  emit({
    type: "start",
    brief: cfg.brief,
    maxIterations: cfg.maxIterations,
    observation: record.observation,
  });

  let painting: Painting | undefined;
  let previousPng: Buffer | undefined;
  let lastCritique: Critique | undefined;

  let failure: unknown;
  let plan: Plan | undefined;
  try {
    if (cfg.planner !== undefined) {
      emit({ type: "planning" });
      const planned = await callWithRetry(
        cfg.planner,
        { system: PLANNER_SYSTEM, prompt: plannerPrompt(cfg.brief, cfg.canvas) },
        parsePlanResult,
        cfg.maxRetries,
        (u) => {
          record.usage.planner = addUsage(record.usage.planner, u);
        },
      );
      record.plannerAttempts = planned.attempts;
      if (planned.refused) record.status = "refused";
      else if (planned.value === undefined) record.status = "invalid_output";
      else {
        plan = planned.value;
        record.plan = plan;
        emit({ type: "planned", plan });
        if (cfg.outDir)
          writeFileSync(join(cfg.outDir, "plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
      }
    }
    // A planner that refused or never produced a valid plan ends the session before any painting.
    const iterations = cfg.planner !== undefined && plan === undefined ? 0 : cfg.maxIterations;
    for (let i = 1; i <= iterations; i++) {
      const painterReq: ModelRequest = {
        system: PAINTER_SYSTEM,
        prompt:
          painting === undefined || lastCritique === undefined
            ? painterFirstPrompt(cfg.brief, cfg.canvas, plan)
            : painterRevisePrompt(cfg.brief, painting, lastCritique.fixes, plan),
      };
      emit({ type: "painting", iteration: i });
      // Streamed previews: only when someone listens, and only when more whole ops have arrived.
      const before = painting;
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
              const partial = partialPainting(soFar, cfg.canvas, before);
              if (partial === undefined || partial.ops <= shownOps) return;
              shownOps = partial.ops;
              emit({ type: "stroke", iteration: i, ...partial });
            };
      const painted = await callWithRetry(
        cfg.painter,
        painterReq,
        painting === undefined
          ? parseFullPainting(cfg.canvas, plan)
          : parseLayerReplacement(painting, plan),
        cfg.maxRetries,
        (u) => {
          record.usage.painter = addUsage(record.usage.painter, u);
        },
        onPartial,
      );
      if (painted.refused) {
        record.status = "refused";
        break;
      }
      if (painted.value === undefined) {
        record.status = "invalid_output";
        break;
      }
      const changed = changedLayers(painting, painted.value);
      painting = painted.value;

      const rendered = renderPainting(painting);
      emit({ type: "painted", iteration: i, painting, png: rendered.png, changed });
      const obs = observe({
        png: rendered.png,
        previousPng,
        focus: lastCritique?.focus,
        condition: record.observation,
        criticProfile: cfg.critic.profile,
        imageTokenBudget: cfg.imageTokenBudget,
      });

      const criticReq: ModelRequest = {
        system: CRITIC_SYSTEM,
        prompt: criticPrompt({
          brief: cfg.brief,
          painting,
          metrics: obs.metrics,
          imageLabels: obs.images.map((im) => im.label),
          iteration: i,
          maxIterations: cfg.maxIterations,
          plan,
        }),
        images: obs.images,
      };
      const critiqued = await callWithRetry(
        cfg.critic,
        criticReq,
        parseCritiqueResult,
        cfg.maxRetries,
        (u) => {
          record.usage.critic = addUsage(record.usage.critic, u);
        },
      );
      if (critiqued.refused) {
        record.status = "refused";
        break;
      }
      if (critiqued.value === undefined) {
        record.status = "invalid_output";
        break;
      }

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
        critique: critiqued.value,
      };
      record.iterations.push(iteration);
      if (cfg.outDir) {
        const stem = join(cfg.outDir, `iter-${String(i).padStart(2, "0")}`);
        writeFileSync(`${stem}.png`, rendered.png);
        writeFileSync(`${stem}.json`, `${JSON.stringify(iteration, null, 2)}\n`);
      }
      emit({ type: "iteration", iteration, png: rendered.png, changed });

      previousPng = rendered.png;
      lastCritique = critiqued.value;
      if (lastCritique.done) {
        record.status = "done";
        break;
      }
    }
  } catch (err) {
    failure = err;
    record.status = "error";
  }

  if (painting !== undefined) record.finalPainting = painting;
  const last = record.iterations.at(-1);
  if (last) record.finalScore = last.critique.score;
  if (cfg.outDir)
    writeFileSync(join(cfg.outDir, "session.json"), `${JSON.stringify(record, null, 2)}\n`);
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
