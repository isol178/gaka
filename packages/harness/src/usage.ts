// What each model call used, and which model each role ran on (docs/plans/web-ui.md, P1). Kept in
// session.json and progress.json, so the spend can be shown while a run goes and worked out again
// later at the prices of the day it ran.
import {
  addUsage,
  type CapabilityProfile,
  costUsd,
  type Usage,
  ZERO_USAGE,
} from "./model/types.ts";

export type Role = "planner" | "painter" | "critic";

export const ROLES: readonly Role[] = ["planner", "painter", "critic"];

/** What a call was for. */
export type CallPurpose = "plan" | "requirements" | "paint" | "critique" | "compare";

/** One reply from a model, in the order they came back. A call that failed has none. */
export interface CallRecord {
  role: Role;
  purpose: CallPurpose;
  /**
   * The iteration the call was for: the one painted, critiqued or compared, or the one the
   * requirements are for. Absent for the plan, which comes before any painting.
   */
  iteration?: number;
  /** 1 for the first reply, 2 for the first re-ask after an unusable one, and so on. */
  attempt: number;
  usage: Usage;
}

/** The model a role ran on, with the price used for the run's spend. */
export interface ModelRecord {
  /** The capability profile id (config/models/<id>.json). */
  profile: string;
  /** The provider's model name. */
  model: string;
  pricing: CapabilityProfile["pricing"];
}

/** The roles a run was set up with. The Planner is absent when there was none. */
export interface RunModels {
  planner?: ModelRecord;
  painter: ModelRecord;
  critic: ModelRecord;
}

export function modelRecord(profile: CapabilityProfile): ModelRecord {
  const { inputPerMTok, outputPerMTok } = profile.pricing;
  return { profile: profile.id, model: profile.model, pricing: { inputPerMTok, outputPerMTok } };
}

/** The usage of the calls added up by role. */
export function usageOfCalls(calls: readonly CallRecord[]): Record<Role, Usage> {
  const total: Record<Role, Usage> = {
    planner: ZERO_USAGE,
    painter: ZERO_USAGE,
    critic: ZERO_USAGE,
  };
  for (const c of calls) total[c.role] = addUsage(total[c.role], c.usage);
  return total;
}

/**
 * The spend in USD at the prices the run recorded. Undefined for a record from before models were
 * kept, whose prices are not known.
 */
export function recordCostUsd(record: {
  models?: RunModels;
  usage: Record<Role, Usage>;
}): number | undefined {
  const { models } = record;
  if (models === undefined) return undefined;
  return ROLES.reduce((n, role) => {
    const m = models[role];
    return m === undefined ? n : n + costUsd(m, record.usage[role]);
  }, 0);
}
