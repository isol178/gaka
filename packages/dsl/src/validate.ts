import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import schema from "../schema/gaka-dsl.schema.json" with { type: "json" };
import type { Op, Painting, Region, ScriptOp } from "./types.gen.ts";

export type ValidationResult = { ok: true; painting: Painting } | { ok: false; errors: string[] };

const ajv = new Ajv2020({
  allErrors: true,
  strict: true,
  discriminator: true,
  // Errors carry the schema they come from, to tell the kinds of region apart.
  verbose: true,
});
const validateSchema = ajv.compile<Painting>(schema);

/**
 * The schema as a model is shown it. `drawn` is left out because only the harness writes it, and the
 * script op as a whole unless scripts are on.
 */
export function schemaForModel({ scripts }: { scripts: boolean }): object {
  const shown = structuredClone(schema) as unknown as {
    $defs: Record<string, { oneOf?: { $ref: string }[]; properties?: Record<string, unknown> }>;
  };
  const { Op, ScriptOp } = shown.$defs;
  if (scripts) {
    delete ScriptOp?.properties?.drawn;
  } else {
    delete shown.$defs.ScriptOp;
    if (Op !== undefined) Op.oneOf = Op.oneOf?.filter((o) => o.$ref !== "#/$defs/ScriptOp") ?? [];
  }
  return shown;
}

/** The op names each list of ops accepts, for the message about an op that does not exist. */
const refsOf = (branches: { $ref: string }[]): string[] =>
  branches.map(({ $ref }) => {
    const def = schema.$defs[$ref.replace("#/$defs/", "") as "FillOp"];
    return def.properties.op.const;
  });
const OP_NAMES = refsOf(schema.$defs.Op.oneOf);
const PAINT_OP_NAMES = refsOf(schema.$defs.TextOp.properties.paint.items.oneOf);

/**
 * What to make of script ops: "drawn" for a painting that is complete, where each must have its
 * lines; "undrawn" for a model's reply, before the harness runs them; "none" for a reply of a model
 * that was not offered the op, which is then as unknown as any other made-up name.
 */
export type ScriptRule = "drawn" | "undrawn" | "none";

/** The script op is only suggested to a model that may use it. */
const opError = (at: string, names: string[], scripts: ScriptRule) =>
  `${at}/op: must be one of ${JSON.stringify(names.filter((n) => n !== "script" || scripts === "undrawn"))}`;

function formatAjvError(e: ErrorObject, scripts: ScriptRule): string {
  const at = e.instancePath === "" ? "(root)" : e.instancePath;
  if (e.keyword === "discriminator") {
    const names = at.includes("/paint/") ? PAINT_OP_NAMES : OP_NAMES;
    return opError(at, names, scripts);
  }
  const extra =
    e.keyword === "additionalProperties"
      ? ` '${String((e.params as { additionalProperty: string }).additionalProperty)}'`
      : e.keyword === "enum"
        ? ` ${JSON.stringify((e.params as { allowedValues: unknown[] }).allowedValues)}`
        : "";
  return `${at}: ${e.message ?? e.keyword}${extra}`;
}

/**
 * Smallest area of a polygon or an ellipse, in pixels of the canvas, that still paints something. Measured in pixels
 * because an eye or a nose is a tiny share of the canvas and yet plainly visible; the check is only
 * there to catch points in a line or in one spot.
 */
export const MIN_REGION_PIXELS = 1;

/** Smallest scatter shape (as a share of its own box) that still shows as a shape. */
export const MIN_SHAPE_AREA = 0.01;

/**
 * Area a polygon paints, in the square of the unit its points use. Regions are filled with the
 * even-odd rule and scatter shapes with the nonzero rule. The shoelace formula does not do here:
 * the lobes of an outline that crosses itself (a bow) cancel out.
 */
export function filledArea(
  points: readonly { x: number; y: number }[],
  rule: "evenodd" | "nonzero",
): number {
  const sides = points
    .map((a, i) => [a, points[(i + 1) % points.length] ?? a] as const)
    .filter(([a, b]) => a.y !== b.y);
  const xAt = ([a, b]: (typeof sides)[number], y: number) =>
    a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x);
  // Between two neighbouring heights where a side ends or two sides cross, the painted width
  // changes linearly, so its value halfway times the height is exact.
  const heights = points.map((pt) => pt.y);
  sides.forEach((s, i) => {
    for (const t of sides.slice(i + 1)) {
      const top = Math.max(Math.min(s[0].y, s[1].y), Math.min(t[0].y, t[1].y));
      const bottom = Math.min(Math.max(s[0].y, s[1].y), Math.max(t[0].y, t[1].y));
      if (top >= bottom) continue;
      const before = xAt(s, top) - xAt(t, top);
      const after = xAt(s, bottom) - xAt(t, bottom);
      if (before * after < 0) heights.push(top + (before / (before - after)) * (bottom - top));
    }
  });
  heights.sort((m, n) => m - n);
  let area = 0;
  heights.slice(1).forEach((bottom, i) => {
    const top = heights[i] ?? bottom;
    const y = (top + bottom) / 2;
    if (y <= top || y >= bottom) return;
    const crossings = sides
      .filter(([a, b]) => a.y < y !== b.y < y)
      .map((s) => ({ x: xAt(s, y), turn: s[0].y < s[1].y ? 1 : -1 }))
      .sort((m, n) => m.x - n.x);
    let winding = 0;
    crossings.forEach((c, n) => {
      winding += c.turn;
      const painted = rule === "nonzero" ? winding !== 0 : n % 2 === 0;
      if (painted) area += ((crossings[n + 1]?.x ?? c.x) - c.x) * (bottom - top);
    });
  });
  return area;
}

const shapeErrors = (op: { op: string; shape?: { x: number; y: number }[] }, at: string) =>
  op.shape !== undefined && filledArea(op.shape, "nonzero") < MIN_SHAPE_AREA
    ? [
        `${at}/shape: encloses almost no area; its points must span the 0 to 1 box, not canvas coordinates`,
      ]
    : [];

/** Colors given twice in a fill or glaze, and settings of the other type of gradient. */
function colorErrors(op: Op, at: string): string[] {
  if (op.op !== "fill" && op.op !== "glaze") return [];
  const { color, gradient } = op;
  if (gradient === undefined) return [];
  const errors: string[] = [];
  if (color !== undefined || ("colorTo" in op && op.colorTo !== undefined))
    errors.push(`${at}: 'gradient' replaces 'color' and 'colorTo'; use one or the other`);
  const foreign =
    gradient.type === "linear" ? (["cx", "cy", "rx", "ry"] as const) : (["angle"] as const);
  for (const key of foreign)
    if (gradient[key] !== undefined)
      errors.push(`${at}/gradient/${key}: does not apply to a ${gradient.type} gradient`);
  return errors;
}

/** What the lines of a script op cannot say in JSON Schema. Stops at the first faulty line. */
function scriptErrors(op: ScriptOp, at: string, scripts: ScriptRule): string[] {
  if (scripts === "none") return [opError(at, OP_NAMES, scripts)];
  if (op.drawn === undefined)
    return scripts === "undrawn" ? [] : [`${at}/drawn: missing; the script has not been run`];
  for (const [i, [color = -1, ...points]] of op.drawn.entries()) {
    if (!Number.isInteger(color) || color < 0 || color >= op.palette.length)
      return [`${at}/drawn/${i}/0: must be the index of a palette color`];
    if (points.length % 3 !== 0)
      return [`${at}/drawn/${i}: needs x, y and width for every point after the color`];
    if (points.some((v, n) => n % 3 === 2 && v < 0))
      return [`${at}/drawn/${i}: widths must not be negative`];
  }
  return [];
}

/** Square pixels a region covers, or undefined for a rectangle, which always paints something. */
function regionPixels(region: Region, { width, height }: Painting["canvas"]): number | undefined {
  if ("points" in region) return filledArea(region.points, "evenodd") * width * height;
  if ("rx" in region) return Math.PI * region.rx * region.ry * Math.min(width, height) ** 2;
  return undefined;
}

/**
 * Drops what the other kinds of region say about a faulty one. A region is checked against all of
 * them, so a slip in a polygon would also be reported as a missing "x", "w", "cx" and so on.
 */
function aboutTheRegionMeant(e: ErrorObject, value: unknown): boolean {
  const name = /^\/regions\/([^/]+)/.exec(e.instancePath)?.[1];
  if (name === undefined) return true;
  const key = name.replaceAll("~1", "/").replaceAll("~0", "~");
  const region = (value as { regions: Record<string, unknown> }).regions[key];
  if (typeof region !== "object" || region === null) return true;
  const has = (...keys: string[]) => keys.some((k) => Object.hasOwn(region, k));
  const { RectRegion, PolygonRegion, EllipseRegion, Region } = schema.$defs;
  const meant = has("points")
    ? PolygonRegion
    : has("cx", "cy", "rx", "ry")
      ? EllipseRegion
      : RectRegion;
  const others: unknown[] = [RectRegion, PolygonRegion, EllipseRegion, Region];
  return e.parentSchema === meant || !others.includes(e.parentSchema);
}

/** Checks that cannot be expressed in JSON Schema (cross-references, geometry). */
function semanticErrors(p: Painting, scripts: ScriptRule): string[] {
  const errors: string[] = [];
  for (const [name, region] of Object.entries(p.regions ?? {})) {
    const pixels = regionPixels(region, p.canvas);
    if (pixels === undefined || pixels >= MIN_REGION_PIXELS) continue;
    const [at, what, why] =
      "points" in region
        ? ["/points", "polygon", "points are collinear or too close together"]
        : ["", "ellipse", "rx or ry is too small"];
    errors.push(
      `/regions/${name}${at}: ${what} encloses no visible area: ${pixels.toFixed(2)} square pixels, needs at least ${MIN_REGION_PIXELS} (${why})`,
    );
  }
  const regions = new Set(Object.keys(p.regions ?? {}));
  const layerIds = new Set<string>();
  p.layers.forEach((layer, li) => {
    if (layerIds.has(layer.id)) errors.push(`/layers/${li}/id: duplicate layer id '${layer.id}'`);
    layerIds.add(layer.id);
    layer.ops.forEach((op, oi) => {
      if (op.op === "script") {
        errors.push(...scriptErrors(op, `/layers/${li}/ops/${oi}`, scripts));
        return;
      }
      if (op.region !== undefined && !regions.has(op.region)) {
        errors.push(`/layers/${li}/ops/${oi}/region: unknown region '${op.region}'`);
      } else if (op.op === "text" && !("w" in (p.regions?.[op.region] ?? {}))) {
        errors.push(
          `/layers/${li}/ops/${oi}/region: text needs a rectangular region; '${op.region}' is ${"points" in (p.regions?.[op.region] ?? {}) ? "a polygon" : "an ellipse"}`,
        );
      }
      errors.push(...shapeErrors(op, `/layers/${li}/ops/${oi}`));
      errors.push(...colorErrors(op, `/layers/${li}/ops/${oi}`));
      if (op.op !== "text") return;
      op.paint?.forEach((inner, pi) => {
        errors.push(...shapeErrors(inner, `/layers/${li}/ops/${oi}/paint/${pi}`));
        errors.push(...colorErrors(inner, `/layers/${li}/ops/${oi}/paint/${pi}`));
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

/** Where a value that may not be a painting has script ops, as paths like /layers/0/ops/1. */
function scriptOpPaths(value: unknown): string[] {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  return list((value as { layers?: unknown } | null)?.layers).flatMap((layer, li) =>
    list((layer as { ops?: unknown } | null)?.ops).flatMap((op, oi) =>
      (op as { op?: unknown } | null)?.op === "script" ? [`/layers/${li}/ops/${oi}`] : [],
    ),
  );
}

/** Validates an already-parsed value against the DSL schema plus semantic rules. */
export function validatePainting(
  value: unknown,
  { scripts = "drawn" }: { scripts?: ScriptRule } = {},
): ValidationResult {
  if (!validateSchema(value)) {
    // An op is checked only against the definition its "op" names (discriminator), so every error is
    // about what was written. Keep the output short for model feedback.
    // An "if" error only repeats that its "then" failed, which is reported by itself.
    const found = (validateSchema.errors ?? []).filter(
      (e) => e.keyword !== "if" && aboutTheRegionMeant(e, value),
    );
    // What is wrong inside an op that does not exist for this model would only advertise it.
    const unknown = scripts === "none" ? scriptOpPaths(value) : [];
    const describe = (e: ErrorObject) => {
      const at = unknown.find((p) => `${e.instancePath}/`.startsWith(`${p}/`));
      return at === undefined ? formatAjvError(e, scripts) : opError(at, OP_NAMES, scripts);
    };
    const errors = [...new Set(found.map(describe))].slice(0, 20);
    return { ok: false, errors };
  }
  const errors = semanticErrors(value, scripts);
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
