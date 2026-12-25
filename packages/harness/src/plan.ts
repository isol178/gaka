import { extractJson } from "@gaka/dsl";
import { Ajv2020 } from "ajv/dist/2020.js";
import schema from "../schema/plan.schema.json" with { type: "json" };
import { withoutNulls } from "./requirements.ts";

/** The Planner's output (concept section 8). Guides the Painter and the Critic. */
export interface Plan {
  composition: string;
  /** Where the eye should land first, and what it should come to after that, in order. */
  focus?: { what: string; x: number; y: number };
  gaze?: string[];
  palette: string[];
  layers: { id: string; intent: string }[];
  doneWhen: string[];
}

export const PLAN_SCHEMA = schema;

const validate = new Ajv2020({ allErrors: true }).compile<Plan>(schema);

export function parsePlan(text: string):
  | { ok: true; plan: Plan }
  /** `usable`: the plan without a faulty focus or gaze, when the rest is sound. */
  | { ok: false; errors: string[]; usable?: Plan } {
  const json = extractJson(text);
  if (!json.ok) return { ok: false, errors: [json.error] };
  const reply = withoutNulls(json.value);
  const errors = planErrors(reply);
  if (errors.length === 0) return { ok: true, plan: reply as Plan };
  if (typeof reply !== "object" || reply === null) return { ok: false, errors };
  const rest: Record<string, unknown> = { ...reply };
  for (const key of ["focus", "gaze"]) {
    if (errors.some((e) => e.startsWith(`/${key}`))) delete rest[key];
  }
  // What is wrong with the rest is told along with it, so one more reply can put everything right.
  const left = planErrors(rest);
  return {
    ok: false,
    errors: [...new Set([...errors, ...left])],
    ...(left.length === 0 ? { usable: rest as unknown as Plan } : {}),
  };
}

function planErrors(value: unknown): string[] {
  if (!validate(value))
    return (validate.errors ?? []).map((e) => `${e.instancePath || "(root)"}: ${e.message}`);
  const ids = value.layers.map((l) => l.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  return dup === undefined ? [] : [`/layers: duplicate layer id '${dup}'`];
}
