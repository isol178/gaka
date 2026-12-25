import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import schema from "../schema/gaka-dsl.schema.json" with { type: "json" };
import type { Painting } from "./types.gen.ts";

export type ValidationResult = { ok: true; painting: Painting } | { ok: false; errors: string[] };

const ajv = new Ajv2020({ allErrors: true, strict: true, discriminator: true });
const validateSchema = ajv.compile<Painting>(schema);

export const DSL_SCHEMA = schema;

/** The op names each list of ops accepts, for the message about an op that does not exist. */
const refsOf = (branches: { $ref: string }[]): string[] =>
  branches.map(({ $ref }) => {
    const def = schema.$defs[$ref.replace("#/$defs/", "") as "FillOp"];
    return def.properties.op.const;
  });
const OP_NAMES = refsOf(schema.$defs.Op.oneOf);
const PAINT_OP_NAMES = refsOf(schema.$defs.TextOp.properties.paint.items.oneOf);

function formatAjvError(e: ErrorObject): string {
  const at = e.instancePath === "" ? "(root)" : e.instancePath;
  if (e.keyword === "discriminator") {
    const names = at.includes("/paint/") ? PAINT_OP_NAMES : OP_NAMES;
    return `${at}/op: must be one of ${JSON.stringify(names)}`;
  }
  const extra =
    e.keyword === "additionalProperties"
      ? ` '${String((e.params as { additionalProperty: string }).additionalProperty)}'`
      : e.keyword === "enum"
        ? ` ${JSON.stringify((e.params as { allowedValues: unknown[] }).allowedValues)}`
        : "";
  return `${at}: ${e.message ?? e.keyword}${extra}`;
}

/** Smallest polygon area (as a share of the canvas) that still paints a visible patch. */
export const MIN_POLYGON_AREA = 1e-4;

/** Shoelace formula in ratio units, so the result is a share of the canvas area. */
export function polygonArea(points: readonly { x: number; y: number }[]): number {
  let twice = 0;
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length] ?? a;
    twice += a.x * b.y - b.x * a.y;
  });
  return Math.abs(twice) / 2;
}

/** Smallest scatter shape (as a share of its own box) that still shows as a shape. */
export const MIN_SHAPE_AREA = 0.01;

const shapeErrors = (op: { op: string; shape?: { x: number; y: number }[] }, at: string) =>
  op.shape !== undefined && polygonArea(op.shape) < MIN_SHAPE_AREA
    ? [
        `${at}/shape: encloses almost no area; its points must span the 0 to 1 box, not canvas coordinates`,
      ]
    : [];

/** Checks that cannot be expressed in JSON Schema (cross-references, geometry). */
function semanticErrors(p: Painting): string[] {
  const errors: string[] = [];
  for (const [name, region] of Object.entries(p.regions ?? {})) {
    if ("points" in region && polygonArea(region.points) < MIN_POLYGON_AREA) {
      errors.push(
        `/regions/${name}/points: polygon encloses no visible area (points are collinear or too close together)`,
      );
    }
  }
  const regions = new Set(Object.keys(p.regions ?? {}));
  const layerIds = new Set<string>();
  p.layers.forEach((layer, li) => {
    if (layerIds.has(layer.id)) errors.push(`/layers/${li}/id: duplicate layer id '${layer.id}'`);
    layerIds.add(layer.id);
    layer.ops.forEach((op, oi) => {
      if (op.region !== undefined && !regions.has(op.region)) {
        errors.push(`/layers/${li}/ops/${oi}/region: unknown region '${op.region}'`);
      } else if (op.op === "text" && "points" in (p.regions?.[op.region] ?? {})) {
        errors.push(
          `/layers/${li}/ops/${oi}/region: text needs a rectangular region; '${op.region}' is a polygon`,
        );
      }
      errors.push(...shapeErrors(op, `/layers/${li}/ops/${oi}`));
      if (op.op !== "text") return;
      op.paint?.forEach((inner, pi) => {
        errors.push(...shapeErrors(inner, `/layers/${li}/ops/${oi}/paint/${pi}`));
        if (inner.region !== undefined && !regions.has(inner.region)) {
          errors.push(
            `/layers/${li}/ops/${oi}/paint/${pi}/region: unknown region '${inner.region}'`,
          );
        }
      });
    });
  });
  return errors;
}

/** Validates an already-parsed value against the DSL schema plus semantic rules. */
export function validatePainting(value: unknown): ValidationResult {
  if (!validateSchema(value)) {
    // An op is checked only against the definition its "op" names (discriminator), so every error is
    // about what was written. Keep the output short for model feedback.
    const errors = [...new Set((validateSchema.errors ?? []).map(formatAjvError))].slice(0, 20);
    return { ok: false, errors };
  }
  const errors = semanticErrors(value);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, painting: value };
}

/**
 * Body of the first ``` fenced block, or undefined. Uses indexOf instead of a regex: model output
 * is untrusted, and the natural regex backtracks polynomially on crafted input (ReDoS).
 */
function fencedBody(text: string): string | undefined {
  const open = text.indexOf("```");
  if (open < 0) return undefined;
  const bodyStart = text.indexOf("\n", open + 3);
  if (bodyStart < 0) return undefined;
  const info = text.slice(open + 3, bodyStart).trim();
  if (info !== "" && info !== "json") return undefined;
  const close = text.indexOf("\n```", bodyStart);
  return close < 0 ? undefined : text.slice(bodyStart + 1, close);
}

/**
 * Extracts a JSON value from raw model output. Accepts bare JSON or a single fenced block,
 * because the harness only assumes "the model returns text containing JSON".
 */
export function extractJson(
  text: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const candidate = (fencedBody(text) ?? text).trim();
  try {
    return { ok: true, value: JSON.parse(candidate) };
  } catch (e) {
    return { ok: false, error: `invalid JSON: ${(e as Error).message}` };
  }
}

export function parsePainting(text: string): ValidationResult {
  const json = extractJson(text);
  return json.ok ? validatePainting(json.value) : { ok: false, errors: [json.error] };
}
