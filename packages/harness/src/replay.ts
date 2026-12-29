// Replays a cassette slowly, so the local pages can be tried and looked at without paying for a
// model (docs/plans/web-ui.md, P2). Nothing here is used by gaka paint or the evals.
import { readFileSync } from "node:fs";
import type { Painting } from "@gaka/dsl";
import { ScriptedAdapter, type ScriptedTurn } from "./model/scripted.ts";
import type {
  CapabilityProfile,
  ModelAdapter,
  ModelRequest,
  ModelResponse,
} from "./model/types.ts";
import type { ObservationCondition } from "./observe.ts";
import type { SessionConfig, SessionLimits } from "./session.ts";

/** Waits before every reply, so a replay goes at the pace of a real run. */
export class SlowAdapter implements ModelAdapter {
  constructor(
    private readonly inner: ModelAdapter,
    private readonly delayMs: number,
  ) {}

  get profile(): CapabilityProfile {
    return this.inner.profile;
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return this.inner.complete(req);
  }
}

/** What a replay needs: a cassette and the settings it was recorded with. */
export interface ReplaySetup {
  brief: string;
  /** Path to the cassette, from the repository root. */
  cassette: string;
  condition: ObservationCondition;
  canvas?: Painting["canvas"];
  maxIterations?: number;
  maxRetries?: number;
  imageTokenBudget?: number;
  compare?: boolean;
  requirements?: boolean;
  composition?: boolean;
  scripts?: boolean;
  painter?: string;
  critic?: string;
  limits?: SessionLimits;
}

/** Settings of a replay case that need a person or a file this command does not provide. */
const UNSUPPORTED = [
  "from",
  "note",
  "notes",
  "chosenVersions",
  "planReviews",
  "style",
  "stopAfter",
] as const;

/** Reads a replay-session case of an eval suite as a replay setup. */
export function loadReplayCase(suitePath: string, id: string): ReplaySetup {
  const suite = JSON.parse(readFileSync(suitePath, "utf8")) as { cases: Record<string, unknown>[] };
  const c = suite.cases.find((x) => x.id === id);
  if (c === undefined) throw new Error(`no case '${id}' in ${suitePath}`);
  if (c.kind !== "replay-session") throw new Error(`case '${id}' is not a replay-session case`);
  const needs = UNSUPPORTED.filter((key) => c[key] !== undefined);
  if (needs.length > 0) {
    throw new Error(`case '${id}' uses ${needs.join(", ")}, which gaka replay does not support`);
  }
  const num = (key: string) => (typeof c[key] === "number" ? (c[key] as number) : undefined);
  const limits: SessionLimits = {};
  for (const key of ["targetScore", "budgetUsd", "maxLayers", "maxOps"] as const) {
    const v = num(key);
    if (v !== undefined) limits[key] = v;
  }
  const flag = (key: string) => (typeof c[key] === "boolean" ? (c[key] as boolean) : undefined);
  const text = (key: string) => (typeof c[key] === "string" ? (c[key] as string) : undefined);
  const canvas = c.canvas as Painting["canvas"] | undefined;
  const maxIterations = num("maxIterations");
  const maxRetries = num("maxRetries");
  const imageTokenBudget = num("imageTokenBudget");
  const compare = flag("compare");
  const requirements = flag("requirements");
  const composition = flag("composition");
  const scripts = flag("scripts");
  const painter = text("painter");
  const critic = text("critic");
  return {
    brief: String(c.brief),
    cassette: String(c.cassette),
    condition: c.condition as ObservationCondition,
    ...(canvas !== undefined ? { canvas } : {}),
    ...(maxIterations !== undefined ? { maxIterations } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(imageTokenBudget !== undefined ? { imageTokenBudget } : {}),
    ...(compare !== undefined ? { compare } : {}),
    ...(requirements !== undefined ? { requirements } : {}),
    ...(composition !== undefined ? { composition } : {}),
    ...(scripts !== undefined ? { scripts } : {}),
    ...(painter !== undefined ? { painter } : {}),
    ...(critic !== undefined ? { critic } : {}),
    ...(Object.keys(limits).length > 0 ? { limits } : {}),
  };
}

/**
 * A session that replays the setup's cassette, waiting `delayMs` before each reply. The models are
 * the scripted profiles, so nothing is billed. `outDir` and `onEvent` are left to the caller.
 */
export function replaySession(
  setup: ReplaySetup,
  cassette: { planner?: ScriptedTurn[]; painter: ScriptedTurn[]; critic: ScriptedTurn[] },
  profiles: Map<string, CapabilityProfile>,
  defaults: { canvas: Painting["canvas"]; delayMs: number },
): SessionConfig {
  const get = (id: string) => {
    const p = profiles.get(id);
    if (p === undefined) throw new Error(`unknown profile '${id}'`);
    return p;
  };
  const slow = (id: string, turns: ScriptedTurn[]) =>
    new SlowAdapter(new ScriptedAdapter(get(id), turns), defaults.delayMs);
  return {
    brief: setup.brief,
    canvas: setup.canvas ?? defaults.canvas,
    painter: slow(setup.painter ?? "scripted", cassette.painter),
    critic: slow(setup.critic ?? "scripted", cassette.critic),
    ...(cassette.planner !== undefined ? { planner: slow("scripted", cassette.planner) } : {}),
    maxIterations: setup.maxIterations ?? 5,
    maxRetries: setup.maxRetries ?? 2,
    observation: setup.condition,
    imageTokenBudget: setup.imageTokenBudget ?? 4000,
    ...(setup.compare !== undefined ? { compare: setup.compare } : {}),
    ...(setup.requirements !== undefined ? { requirements: setup.requirements } : {}),
    ...(setup.composition !== undefined ? { composition: setup.composition } : {}),
    ...(setup.scripts !== undefined ? { scripts: setup.scripts } : {}),
    ...(setup.limits !== undefined ? { limits: setup.limits } : {}),
  };
}
