import { extractJson } from "@gaka/dsl";
import { Ajv2020 } from "ajv/dist/2020.js";
import schema from "../schema/critique.schema.json" with { type: "json" };
import type { Box } from "./observe.ts";
import { type Check, withoutNulls } from "./requirements.ts";

/** What a fix is about: six aspects of composition first, then everything else. */
export type Aspect =
  | "focus"
  | "flow"
  | "balance"
  | "values"
  | "spacing"
  | "depth"
  | "brief"
  | "form"
  | "color"
  | "finish"
  | "text";

export interface Fix {
  layer: string;
  aspect?: Aspect;
  /** The part of the picture the problem is in. */
  where?: Box;
  problem?: string;
  /** One way to solve it. */
  instruction: string;
}

/** How the picture reads. An estimate by the Critic, not a measurement of anybody's eyes. */
export interface Composition {
  /** Where the eye goes, in order. */
  path: { what: string; x: number; y: number }[];
  /** Where it comes to rest. */
  rest?: string;
  problems?: string[];
}

export interface Critique {
  /** Whether each requirement of the revision is met. Absent when there were none. */
  checks?: Check[];
  /** Only when the Critic was asked for it and saw the whole picture. */
  composition?: Composition;
  score: number;
  done: boolean;
  fixes: Fix[];
  focus?: Box;
}

const validate = new Ajv2020({ allErrors: true }).compile<Critique>(schema);

export function parseCritique(text: string):
  | { ok: true; critique: Critique }
  /** `usable`: the critique without its faulty optional parts, when the rest is sound. */
  | { ok: false; errors: string[]; usable?: Critique } {
  const json = extractJson(text);
  if (!json.ok) return { ok: false, errors: [json.error] };
  const reply = withoutNulls(json.value);
  if (validate(reply)) return { ok: true, critique: reply };
  const found = validate.errors ?? [];
  const errors = found.map((e) => `${e.instancePath || "(root)"}: ${e.message}`);
  const rest = withoutFaultyNotes(
    reply,
    found.map((e) => e.instancePath),
  );
  return { ok: false, errors, ...(validate(rest) ? { usable: rest } : {}) };
}

/** Leaves out the optional notes on composition the errors are about. */
function withoutFaultyNotes(reply: unknown, paths: string[]): unknown {
  const rest = structuredClone(reply) as {
    composition?: unknown;
    fixes?: Record<string, unknown>[];
  } | null;
  for (const path of paths) {
    const [, key, index, note] = path.split("/");
    if (key === "composition") delete rest?.composition;
    if (key === "fixes" && (note === "aspect" || note === "where" || note === "problem"))
      delete rest?.fixes?.[Number(index)]?.[note];
  }
  return rest;
}
