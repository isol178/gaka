import { extractJson } from "@gaka/dsl";
import { Ajv2020 } from "ajv/dist/2020.js";
import schema from "../schema/plan.schema.json" with { type: "json" };

/** The Planner's output (concept section 8). Guides the Painter and the Critic. */
export interface Plan {
  composition: string;
  palette: string[];
  layers: { id: string; intent: string }[];
  doneWhen: string[];
}

export const PLAN_SCHEMA = schema;

const validate = new Ajv2020({ allErrors: true }).compile<Plan>(schema);

export function parsePlan(
  text: string,
): { ok: true; plan: Plan } | { ok: false; errors: string[] } {
  const json = extractJson(text);
  if (!json.ok) return { ok: false, errors: [json.error] };
  if (!validate(json.value)) {
    return {
      ok: false,
      errors: (validate.errors ?? []).map((e) => `${e.instancePath || "(root)"}: ${e.message}`),
    };
  }
  const ids = json.value.layers.map((l) => l.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup !== undefined) return { ok: false, errors: [`/layers: duplicate layer id '${dup}'`] };
  return { ok: true, plan: json.value };
}
