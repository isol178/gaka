import { DSL_SCHEMA, type Painting } from "@gaka/dsl";
import { PLAN_SCHEMA, type Plan } from "./plan.ts";
import type { SizeLimits } from "./session.ts";

// Plain instructions + the schema + one small example: no model-specific prompt tricks (7.1).
const EXAMPLE = {
  version: "0.1",
  canvas: { width: 512, height: 384, seed: 7 },
  regions: { sky: { x: 0, y: 0, w: 1, h: 0.6 } },
  layers: [
    {
      id: "background",
      ops: [
        { op: "fill", color: "#9db7d5", colorTo: "#f2d8b8" },
        {
          op: "stroke",
          region: "sky",
          dir: "horizontal",
          length: "short",
          palette: ["#c9d8e8"],
          opacity: 0.4,
        },
      ],
    },
  ],
};

export const PAINTER_SYSTEM = `You are the Painter in a painting harness. You paint by writing JSON in the Gaka DSL.
Reply with exactly one JSON value and nothing else.
Coordinates and sizes are ratios from 0 to 1. Colors are #rrggbb.
Write words only with the text op; never draw letters with strokes, fills or polygons. Paint what lies behind
the words first, and keep it calm enough to read them. A title can have character: a "heavy" or "hand" font,
"paint" inside the letters that matches the picture, a little variation in "letters". Keep small text plain.
Give foliage, clouds, mist and light on water a soft edge with "feather" on their strokes. A fill always
has a hard edge, so under feathered strokes keep it well inside their region, or leave it out. Feather does
not hide a rectangle: outline a tree crown or a cloud with several overlapping polygon regions. Use scatter
for many small things whose shape matters, such as leaves, petals or birds, and draw that shape
recognizably; do not place them one by one.

DSL JSON Schema:
${JSON.stringify(DSL_SCHEMA)}

Example painting:
${JSON.stringify(EXAMPLE)}`;

const SEES_PAINTING = `The attached image is this painting as it looks now. Compare it with the JSON to find which ops cause
each problem. In the layers you rewrite, also fix flaws you can see that nobody asked about, such as
visible polygon edges or stray lines, and keep what already looks good.
`;

/** The size limits as one line for the model, or nothing when there are none. */
function sizeLine(size: SizeLimits): string {
  const parts = [
    ...(size.maxLayers !== undefined ? [`at most ${size.maxLayers} layers`] : []),
    ...(size.maxOps !== undefined ? [`at most ${size.maxOps} ops across all layers`] : []),
  ];
  return parts.length === 0 ? "" : `Size limit for the whole painting: ${parts.join(", ")}.\n`;
}

export function painterFirstPrompt(
  brief: string,
  canvas: Painting["canvas"],
  plan?: Plan,
  size: SizeLimits = {},
): string {
  if (plan === undefined) {
    return `Brief: ${brief}
Canvas: ${JSON.stringify(canvas)} (use exactly this canvas).
${sizeLine(size)}Choose the layers yourself, back to front, as many as the painting needs (for example background,
midground, subject), and return the full painting JSON.`;
  }
  return `Brief: ${brief}
Canvas: ${JSON.stringify(canvas)} (use exactly this canvas).
${planBlock(plan)}
Follow the plan: use exactly the planned layer ids in that order and stay close to its palette.
${sizeLine(size)}Return the full painting JSON.`;
}

function planBlock(plan: Plan): string {
  return `Plan from the Planner:
${JSON.stringify(plan)}`;
}

export function painterRevisePrompt(
  brief: string,
  painting: Painting,
  fixes: { layer: string; instruction: string }[],
  plan?: Plan,
  /**
   * Instructions from a person (a branch's --note, or notes sent while the run goes). They come
   * before the Critic's fixes.
   */
  notes: string[] = [],
  size: SizeLimits = {},
  /** Whether the request carries an image of the current painting. */
  seesPainting = false,
): string {
  const critic =
    fixes.length === 0
      ? ""
      : `Critic's requested fixes${notes.length > 0 ? " (use them only where they agree with the person's request)" : ""}:
${fixes.map((f, i) => `${i + 1}. [${f.layer}] ${f.instruction}`).join("\n")}

`;
  const named = [...new Set(fixes.map((f) => f.layer))].join(", ");
  const ask =
    notes.length === 0
      ? fixes.length === 0
        ? "Rewrite the layers that most need work."
        : `${critic}Address every fix in this one reply: rewrite all the layers they name (${named}).`
      : `The person asks for ${notes.length === 1 ? "this change" : "these changes"} (they come first):
${notes.map((n, i) => `${i + 1}. ${n}`).join("\n")}

${critic}Rewrite every layer needed to carry out the person's request.`;
  return `Brief: ${brief}
${plan === undefined ? "" : `${planBlock(plan)}\n`}Current painting:
${JSON.stringify(painting)}
${seesPainting ? SEES_PAINTING : ""}
${ask} Reply with one JSON object, using only the keys you need, in this order:
{"regions": {<new regions only>}, "remove": [<layer ids>], "order": [<layer ids>], "layers": [<each complete new layer object>]}
- "layers": a layer with an existing id replaces that layer; a new id adds a layer. Leave out layers that stay as they are.
- "order": every layer id after the change, back to front. Give it when a new layer belongs behind another one
  or to reorder layers; without it, new layers go in front.
- "remove": layers to delete because the painting is better without them.${plan === undefined ? "" : " Planned layers must stay."}
- "regions": existing regions cannot change. When a shape itself is wrong (an outline, a hard edge), add a region
  under a new name and use it in the rewritten layers.
${sizeLine(size)}`;
}

export function retryPrompt(previousPrompt: string, errors: string[]): string {
  return `${previousPrompt}

Your previous reply was rejected:
${errors.map((e) => `- ${e}`).join("\n")}
Fix these problems and reply with JSON only.`;
}

const TASTE = `Brush texture, roughness and smoothness are style choices: do not mark them down or ask to change them
unless they conflict with the brief or the person's style memo.`;

export const CRITIC_SYSTEM = `You are the Critic in a painting harness. Judge how well the painting fulfils the brief.
Be strict: a score of 7 or more means a viewer would call it a finished, pleasing painting.
${TASTE}
Reply with exactly one JSON object:
{"score": 0-10, "done": boolean, "fixes": [{"layer": "<layer id, or a new id for something that needs its own layer>", "instruction": "<concrete change>"}] (at most 3, most important first),
 "focus": {"x","y","w","h"} (optional: a region you want to inspect at high resolution next time)}`;

export const COMPARE_SYSTEM = `You are the Critic in a painting harness. You are shown two versions of a painting of the same brief.
Say which one fulfils the brief better.
${TASTE}
Reply with exactly one JSON object:
{"better": "first" | "second" | "same", "reason": "<one sentence>"}`;

/** What a person asked for along the way. The Critic must not count it against the painting. */
function requestsBlock(requests: string[]): string {
  if (requests.length === 0) return "";
  return `The person asked for these changes while the painting was being made. Judge by them too: they come
before the brief, the plan and any style memo where they differ, and a later one before an earlier one:
${requests.map((r, i) => `${i + 1}. ${r}`).join("\n")}
`;
}

export function comparePrompt(brief: string, requests: string[] = []): string {
  return `Brief: ${brief}
${requestsBlock(requests)}The first image is the first version and the second image is the second version.`;
}

const TEXT_METRICS = `
In "text", contrast is the WCAG ratio of the letters to what is behind them (below 3 is hard to read, below 4.5
for small text; about 1 means the text is covered), px is the size of the letters (below about 10 they are too
small to read), and overlaps names other texts it runs into. Every text is
already known to fit its frame, and small text may look blurred in a thumbnail: rely on these numbers for that.`;

export function criticPrompt(input: {
  brief: string;
  painting: Painting;
  metrics: Record<string, unknown>;
  imageLabels: string[];
  iteration: number;
  maxIterations: number;
  plan?: Plan | undefined;
  /** Size limits the next revision is held to. */
  size?: SizeLimits;
  /** What a person asked for so far in this run. */
  requests?: string[];
}): string {
  const layers = input.painting.layers.map((l) => `${l.id}: ${l.ops.map((o) => o.op).join(", ")}`);
  const limit = sizeLine(input.size ?? {});
  return `Brief: ${input.brief}
${requestsBlock(input.requests ?? [])}Iteration ${input.iteration} of ${input.maxIterations}.
${limit === "" ? "" : `${limit}Ask only for fixes the Painter can make within it.\n`}Layers:
${layers.join("\n")}
Image metrics (luminance/saturation in 0..1, grid is 3x3 mean luminance):
${JSON.stringify(input.metrics)}${"text" in input.metrics ? TEXT_METRICS : ""}
Images attached: ${input.imageLabels.length > 0 ? input.imageLabels.join(", ") : "none (judge from metrics and layer list)"}${input.plan === undefined ? "" : criteriaBlock(input.plan)}`;
}

function criteriaBlock(plan: Plan): string {
  return `
Planned composition: ${plan.composition}
Set "done": true only when every one of these holds:
${plan.doneWhen.map((d) => `- ${d}`).join("\n")}`;
}

export const PLANNER_SYSTEM = `You are the Planner in a painting harness. You do not paint. You decide the composition,
the palette, the layers (back to front, as many as the painting needs) and the criteria for calling the painting finished.
A Painter then paints with your plan in a small DSL: flat or gradient fills, translucent glazes,
brush strokes, noise texture, each limited to a rectangular or polygon region given as 0..1 ratios,
and words set inside a rectangle in a sans, serif, heavy (very thick) or hand (handwritten) font, whose letters
can be painted with those same tools and vary in size, tilt and height.
Keep the plan achievable with those tools, and make each criterion something a Critic can check by looking.
Reply with exactly one JSON value and nothing else.

Plan JSON Schema:
${JSON.stringify(PLAN_SCHEMA)}`;

export function plannerPrompt(
  brief: string,
  canvas: Painting["canvas"],
  size: SizeLimits = {},
): string {
  return `Brief: ${brief}
Canvas: ${canvas.width}x${canvas.height} pixels.
${sizeLine(size)}Return the plan JSON.`;
}

/** Asks the Planner to rework its plan after the person asked for a change (roadmap item 7). */
export function plannerRevisePrompt(
  brief: string,
  canvas: Painting["canvas"],
  plan: Plan,
  note: string,
  size: SizeLimits = {},
): string {
  return `Brief: ${brief}
Canvas: ${canvas.width}x${canvas.height} pixels.
Your plan:
${JSON.stringify(plan)}
The person read this plan before any painting and asks for this change:
${note}
Rework the plan to follow the person's request, keeping what they did not ask to change.
${sizeLine(size)}Return the full plan JSON.`;
}
