// Reading a Painter reply while it is still arriving (roadmap item 2, true streaming).
// Only whole ops count: the reply is cut right after the last op that is fully closed, the open
// brackets are closed, and each op is checked against the schema before it is shown.
import { type Layer, type Painting, validatePainting } from "@gaka/dsl";
import { previewOp } from "./script/painting.ts";
import { addRegions, arrangeLayers, replaceLayer, replyLayers } from "./session.ts";

interface Frame {
  closer: "}" | "]";
  /** The object key this container is the value of, if any. */
  key?: string;
  /** For objects: whether the next string is a key. */
  expectKey: boolean;
}

/**
 * Parses the start of a JSON reply that may be cut off anywhere. It is cut after the last object
 * that closes inside an `ops` array, and the containers still open there are closed. Returns
 * undefined until at least one op has closed (or the whole value has, when it parses).
 */
export function completePartialJson(text: string): unknown {
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  const stack: Frame[] = [];
  let lastKey: string | undefined;
  let stringStart = -1;
  let escaped = false;
  let cut = -1;
  let cutClosers = "";
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (stringStart >= 0) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') {
        const top = stack.at(-1);
        if (top?.closer === "}" && top.expectKey) {
          try {
            lastKey = JSON.parse(text.slice(stringStart, i + 1)) as string;
          } catch {
            return undefined;
          }
          top.expectKey = false;
        }
        stringStart = -1;
      }
      continue;
    }
    switch (c) {
      case '"':
        stringStart = i;
        break;
      case "{":
      case "[": {
        const parent = stack.at(-1);
        const key = parent?.closer === "}" ? lastKey : undefined;
        stack.push({
          closer: c === "{" ? "}" : "]",
          ...(key !== undefined ? { key } : {}),
          expectKey: c === "{",
        });
        break;
      }
      case ",": {
        const top = stack.at(-1);
        if (top?.closer === "}") top.expectKey = true;
        break;
      }
      case "}":
      case "]": {
        stack.pop();
        if (stack.length === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1));
          } catch {
            return undefined;
          }
        }
        const parent = stack.at(-1);
        if (c === "}" && parent?.closer === "]" && parent.key === "ops") {
          cut = i + 1;
          cutClosers = stack
            .map((f) => f.closer)
            .reverse()
            .join("");
        }
        break;
      }
    }
  }
  if (cut < 0) return undefined;
  try {
    return JSON.parse(text.slice(start, cut) + cutClosers);
  } catch {
    return undefined;
  }
}

export interface PartialPainting {
  painting: Painting;
  /** The layers the reply is painting; a page draws these op by op. */
  changed: string[];
  /** Whole ops received so far, across those layers. */
  ops: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The longest run of ops, in painting order, that each pass the schema on their own. Stopping
 * at the first bad op keeps the preview a prefix of the final painting, so it only ever grows.
 */
function validPrefix(
  layers: unknown[],
  canvas: Painting["canvas"],
  regions: Painting["regions"],
  scripts: boolean,
): Layer[] {
  const out: Layer[] = [];
  for (const raw of layers) {
    if (!isObject(raw) || typeof raw.id !== "string" || !Array.isArray(raw.ops)) return out;
    const ops: Layer["ops"] = [];
    for (const written of raw.ops) {
      const op = scripts ? previewOp(written) : written;
      const probe = {
        version: "0.1",
        canvas,
        ...(regions !== undefined ? { regions } : {}),
        layers: [{ id: raw.id, ops: [op] }],
      };
      if (!validatePainting(probe, { scripts: scripts ? "drawn" : "none" }).ok) {
        if (ops.length > 0) out.push({ id: raw.id, ops });
        return out;
      }
      ops.push(op as Layer["ops"][number]);
    }
    out.push({ id: raw.id, ops });
  }
  return out;
}

/**
 * What a Painter reply that is still arriving would paint so far. `current` is the painting
 * being revised (the reply is then {"layers": [...]} or {"layer": ...}); without it the reply is a whole painting.
 * Returns undefined while no whole op has arrived.
 */
export function partialPainting(
  text: string,
  canvas: Painting["canvas"],
  current?: Painting,
  /** Whether the Painter may use the script op. */
  scripts = false,
): PartialPainting | undefined {
  const value = completePartialJson(text);
  if (!isObject(value)) return undefined;
  if (current !== undefined) {
    const base = addRegions(current, value);
    if (!base.ok) return undefined;
    const layers = validPrefix(replyLayers(value) ?? [], canvas, base.value.regions, scripts);
    if (layers.length === 0) return undefined;
    return {
      painting: arrangeLayers(layers.reduce(replaceLayer, base.value), value),
      changed: layers.map((l) => l.id),
      ops: layers.reduce((n, l) => n + l.ops.length, 0),
    };
  }
  if (!Array.isArray(value.layers)) return undefined;
  const regions = isObject(value.regions) ? (value.regions as Painting["regions"]) : undefined;
  const layers = validPrefix(value.layers, canvas, regions, scripts);
  const ops = layers.reduce((n, l) => n + l.ops.length, 0);
  if (ops === 0) return undefined;
  const painting = {
    version: "0.1",
    canvas,
    ...(regions !== undefined ? { regions } : {}),
    layers,
  } as Painting;
  return { painting, changed: layers.map((l) => l.id), ops };
}
