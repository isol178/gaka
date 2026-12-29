import { type Painting, schemaForModel } from "@gaka/dsl";
import type { Composition, Fix } from "./critique.ts";
import type { Box } from "./observe.ts";
import { PLAN_SCHEMA, type Plan } from "./plan.ts";
import {
  type Definition,
  type Finding,
  MAX_REQUIREMENTS,
  REQUIREMENTS_SCHEMA,
  type Requirement,
} from "./requirements.ts";
import { withoutDrawn } from "./script/painting.ts";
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

const painterSystem = (
  dsl: object,
) => `You are the Painter in a painting harness. You paint by writing JSON in the Gaka DSL.
Reply with exactly one JSON value and nothing else.
Coordinates and sizes are ratios from 0 to 1. Colors are #rrggbb.
Write words only with the text op; never draw letters with strokes, fills or polygons. Paint what lies behind
the words first, and keep it calm enough to read them. A title can have character: a "heavy" or "hand" font,
"paint" inside the letters that matches the picture, a little variation in "letters". Keep small text plain.
Give foliage, clouds, mist, shadows and light a soft edge with "feather", on the fills and glazes as well as
the strokes; keep hard edges for things that have them, such as books or buildings. Feather does
not hide a rectangle: outline a tree crown or a cloud with several overlapping polygon regions. Use scatter
for many small things whose shape matters, such as leaves, petals or birds, and draw that shape
recognizably; do not place them one by one.

DSL JSON Schema:
${JSON.stringify(dsl)}

Example painting:
${JSON.stringify(EXAMPLE)}`;

export const PAINTER_SYSTEM = painterSystem(schemaForModel({ scripts: false }));
/** For a run whose Painter may compute shapes with the script op. Only the schema differs. */
export const PAINTER_SCRIPT_SYSTEM = painterSystem(schemaForModel({ scripts: true }));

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

/** Where a problem is, in the ratios the DSL uses too. */
function area({ x, y, w, h }: Box): string {
  const span = (from: number, size: number) =>
    `${from.toFixed(2)}-${Math.min(1, from + size).toFixed(2)}`;
  return `x ${span(x, w)}, y ${span(y, h)}`;
}

/** What is wrong and where, when the Critic said so. */
function problemNote({ problem, where }: Pick<Finding, "problem" | "where">): string {
  const parts = [
    ...(problem === undefined ? [] : [`problem: ${problem}`]),
    ...(where === undefined ? [] : [`area: ${area(where)}`]),
  ];
  return parts.length === 0 ? "" : ` (${parts.join("; ")})`;
}

export function painterRevisePrompt(
  brief: string,
  painting: Painting,
  fixes: Fix[],
  plan?: Plan,
  /**
   * Instructions from a person (a branch's --note, or notes sent while the run goes). They come
   * before the Critic's fixes.
   */
  notes: string[] = [],
  size: SizeLimits = {},
  /** Whether the request carries an image of the current painting. */
  seesPainting = false,
  /** What the Planner decided for this revision. It takes the place of the Critic's fixes. */
  definition?: Definition,
): string {
  const critic =
    fixes.length === 0
      ? ""
      : `Critic's requested fixes${notes.length > 0 ? " (use them only where they agree with the person's request)" : ""}:
${fixes.map((f, i) => `${i + 1}. [${f.layer}] ${f.instruction}${problemNote(f)}`).join("\n")}

`;
  const named = [...new Set(fixes.map((f) => f.layer))].join(", ");
  const ask =
    definition !== undefined
      ? requirementsAsk(definition, notes)
      : notes.length === 0
        ? fixes.length === 0
          ? "Rewrite the layers that most need work."
          : `${critic}Address every fix in this one reply: rewrite all the layers they name (${named}).`
        : `The person asks for ${notes.length === 1 ? "this change" : "these changes"} (they come first):
${notes.map((n, i) => `${i + 1}. ${n}`).join("\n")}

${critic}Rewrite every layer needed to carry out the person's request.`;
  return `Brief: ${brief}
${plan === undefined ? "" : `${planBlock(plan)}\n`}Current painting:
${JSON.stringify(withoutDrawn(painting))}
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

/** The Painter's task when the Planner has set requirements: what must hold, not how to paint it. */
function requirementsAsk(d: Definition, notes: string[]): string {
  const needs = d.needs.map((n) => {
    const lines = d.requirements
      .filter((r) => r.need === n.id)
      .map(
        (r) =>
          `- ${r.id} (${r.priority}): ${r.statement}\n  Check: ${r.check}${r.layers.length > 0 ? `\n  Layers that will probably change: ${r.layers.join(", ")}` : ""}`,
      );
    return `Need: ${n.need}\n${lines.join("\n")}`;
  });
  const adopted = d.findings.filter(
    (f) =>
      f.layer !== undefined && d.triage.some((t) => t.finding === f.id && t.decision === "adopt"),
  );
  return `${
    notes.length === 0
      ? ""
      : `The person asks for this, in their own words (it comes before everything else):
${notes.map((n, i) => `${i + 1}. ${n}`).join("\n")}

`
  }The Planner set these requirements for the next version:
${needs.join("\n")}
${d.keep.length === 0 ? "" : `Keep these as good as they are now:\n${d.keep.map((k) => `- ${k}`).join("\n")}\n`}${
  adopted.length === 0
    ? ""
    : `The Critic's suggestions behind them (one possible way each, not orders):
${adopted.map((f) => `- [${f.layer}] ${f.text}${problemNote(f)}`).join("\n")}
`
}
Decide yourself how to paint it. Meet every requirement in this one reply: rewrite all the layers that takes.`;
}

export function retryPrompt(previousPrompt: string, errors: string[]): string {
  return `${previousPrompt}

Your previous reply was rejected:
${errors.map((e) => `- ${e}`).join("\n")}
Fix these problems and reply with JSON only.`;
}

const TASTE = `Brush texture, roughness and smoothness are style choices: do not mark them down or ask to change them
unless they conflict with the brief or the person's style memo.`;

const CRITIC_ROLE = `You are the Critic in a painting harness. Judge how well the painting fulfils the brief.
Be strict: a score of 7 or more means a viewer would call it a finished, pleasing painting.
${TASTE}`;

export const CRITIC_SYSTEM = `${CRITIC_ROLE}
Reply with exactly one JSON object:
{"score": 0-10, "done": boolean, "fixes": [{"layer": "<layer id, or a new id for something that needs its own layer>", "instruction": "<concrete change>"}] (at most 3, most important first),
 "focus": {"x","y","w","h"} (optional: a region you want to inspect at high resolution next time)}`;

/**
 * The Critic's instructions when it is also asked about composition. It says how the picture reads
 * before it scores or asks for anything, so the fixes follow from what it saw.
 */
export const CRITIC_COMPOSITION_SYSTEM = `${CRITIC_ROLE}
Before you score, look at the picture as a viewer would and say how it reads: where the eye goes, in order, where it
comes to rest, and what is wrong with that, if anything. Consider these where they apply:
- focus: does the eye land on the subject of the brief first, or does something else stand out more?
- flow: do lines, light and placement lead to the subject, without running out of the picture or getting stuck?
- balance: does size, darkness or detail weigh too much on one side?
- values: seen small, do the big light and dark shapes still show the subject?
- spacing: does the subject have room, and do things avoid barely touching each other or an edge?
- depth: can the foreground, the middle and the background be told apart?
Rules such as thirds or symmetry are not goals: never ask for a change only because one is broken. What the brief or the
plan intends comes first, and a flat or abstract picture need not have depth. No problems is a fine answer.
In the first half of the iterations, fix composition before finish: moving the subject later wastes the detail on it.
Reply with exactly one JSON object, its keys in this order:
{"composition": {"path": [{"what": "<what is there>", "x": 0-1, "y": 0-1}] (1 to 6, in the order the eye takes), "rest": "<where it comes to rest>", "problems": ["<problem>"]},
 "score": 0-10, "done": boolean,
 "fixes": [{"layer": "<layer id, or a new id for something that needs its own layer>",
   "aspect": "focus" | "flow" | "balance" | "values" | "spacing" | "depth" | "brief" | "form" | "color" | "finish" | "text",
   "where": {"x","y","w","h"} (the area, as 0-1 ratios), "problem": "<what is wrong there, not just that it could be better>",
   "instruction": "<concrete change>"}] (at most 3 in all, most important first),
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

const SCRIPT_METRICS = `
"scripts" has the lines the Painter computed with code, per op: box is where they all lie, in 0..1 of the canvas from
the top left, and past counts the lines that go beyond each edge of it. Going past an edge is often meant, as with
grass that grows from below. Where a shape that should be whole is cut off, or lies away from what it belongs to, ask
for a fix and say how far to move or shrink it.`;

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
  /** What this version was meant to achieve; each one needs an answer in "checks". */
  requirements?: Requirement[] | undefined;
  /** Whether the Critic is asked how the picture reads. */
  composition?: boolean;
}): string {
  const layers = input.painting.layers.map((l) => `${l.id}: ${l.ops.map((o) => o.op).join(", ")}`);
  const limit = sizeLine(input.size ?? {});
  return `Brief: ${input.brief}
${requestsBlock(input.requests ?? [])}Iteration ${input.iteration} of ${input.maxIterations}.
${limit === "" ? "" : `${limit}Ask only for fixes the Painter can make within it.\n`}Layers:
${layers.join("\n")}
Image metrics (luminance/saturation in 0..1, grid is 3x3 mean luminance):
${JSON.stringify(input.metrics)}${"text" in input.metrics ? TEXT_METRICS : ""}${"scripts" in input.metrics ? SCRIPT_METRICS : ""}
Images attached: ${input.imageLabels.length > 0 ? input.imageLabels.join(", ") : "none (judge from metrics and layer list)"}${input.imageLabels.includes("tones") ? TONES_VIEW : ""}${input.plan === undefined ? "" : `${criteriaBlock(input.plan)}${input.composition ? intentBlock(input.plan) : ""}`}${requirementsBlock(input.requirements ?? [])}`;
}

function requirementsBlock(requirements: Requirement[]): string {
  if (requirements.length === 0) return "";
  return `
This version was painted to meet these requirements:
${requirements.map((r) => `- ${r.id} (${r.priority}): ${r.statement} Check: ${r.check}`).join("\n")}
Look at each one first, and start your JSON object with one more key, "checks", that answers every id once:
"checks": [{"id": "<id>", "result": "met" | "partly" | "unmet", "evidence": "<what you see>"}]
"done" cannot be true while a "must" is not "met". Then judge the whole painting as usual: "fixes" are for whatever
matters most now, also outside these requirements.`;
}

const TONES_VIEW = `
"tones" is the whole picture made small and reduced to dark, middle and light. Use it only to judge the big light and
dark shapes: colors, soft steps and small things are missing from it on purpose. The steps are fixed thirds of the
brightness, so a picture meant to be dark or bright, such as a night scene, may show only one or two of them. That
alone is no problem and no reason to ask for more contrast: look at the other image to see whether the subject stands out.`;

/** What the plan wants the eye to do, for the Critic to hold its own reading against. */
function intentBlock({ focus, gaze }: Plan): string {
  if (focus === undefined && gaze === undefined) return "";
  return `
${focus === undefined ? "" : `Planned focus: ${focus.what}, at x ${focus.x.toFixed(2)}, y ${focus.y.toFixed(2)}\n`}${gaze === undefined ? "" : `Planned order for the eye: ${gaze.join(" -> ")}\n`}Write the "path" in "composition" from the picture alone, not from this plan. Then compare the two: where the eye goes
elsewhere and the picture is weaker for it, say so in "problems". Where it works as well another way, leave it.`;
}

function criteriaBlock(plan: Plan): string {
  return `
Planned composition: ${plan.composition}
Set "done": true only when every one of these holds:
${plan.doneWhen.map((d) => `- ${d}`).join("\n")}`;
}

const plannerSystem = (
  more: string,
  schema: object,
) => `You are the Planner in a painting harness. You do not paint. You decide the composition,
the palette, the layers (back to front, as many as the painting needs) and the criteria for calling the painting finished.
A Painter then paints with your plan in a small DSL: flat or gradient fills, translucent glazes,
brush strokes, noise texture, each limited to a rectangle, an ellipse, or a polygon with straight or smooth sides, given as 0..1 ratios,
and words set inside a rectangle in a sans, serif, heavy (very thick) or hand (handwritten) font, whose letters
can be painted with those same tools and vary in size, tilt and height.
Keep the plan achievable with those tools, and make each criterion something a Critic can check by looking.
${more}Reply with exactly one JSON value and nothing else.

Plan JSON Schema:
${JSON.stringify(schema)}`;

const { focus: _focus, gaze: _gaze, ...plainPlan } = PLAN_SCHEMA.properties;
export const PLANNER_SYSTEM = plannerSystem("", { ...PLAN_SCHEMA, properties: plainPlan });

/** The Planner's instructions when the Critic will also look at composition. */
export const PLANNER_COMPOSITION_SYSTEM = plannerSystem(
  `Say in "focus" where the eye should land first and in "gaze" what it should come to after that, big words such as a
title included. The Critic compares the picture with both. Leave them out when the brief wants no such order, as in a
pattern.
`,
  PLAN_SCHEMA,
);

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

export const REQUIREMENTS_SYSTEM = `You are the Planner in a painting harness. A painting is being revised in rounds. You do not paint.
Before each round you turn findings into requirements, the way an analyst does in software development:
- A finding is a symptom somebody saw. The Critic's findings name one possible fix; you need not follow it.
- A need is what is really wanted behind the findings. Findings with the same cause share one need.
- A requirement is a condition the next version must meet. Say what must hold, never how to paint it: no
  tools, coordinates or color values. Make it something a Critic can check by looking or from the metrics.
  "Make it more natural" is too vague; "the brightest area is on the lake, not in the sky" can be checked.
Decide on every finding: adopt it, defer it to a later round, or reject it. Give a reason to defer or reject.
What a person asks for is always adopted, as a "must", and wins where it differs from the Critic. Only when a
later request of theirs contradicts an earlier one may the earlier one be rejected.
At most ${MAX_REQUIREMENTS} requirements per round, not counting those from a person. Prefer the few that matter most to the
brief, and early on settle composition and big shapes before finish. List in "keep" what already works.
An open requirement (r1, r2, ...) counts as a finding. To carry it on, repeat it with its "id" and name that id
in the need's "from". If it was missed twice in a row, do not repeat it as it is: split it, change the condition,
or drop it.
Reply with exactly one JSON value and nothing else.

Requirements JSON Schema:
${JSON.stringify(REQUIREMENTS_SCHEMA)}`;

/** One version the Planner may paint from, with everything it has to decide on if it picks it. */
export interface PlannerVersion {
  key: "current" | "previous";
  score?: number | undefined;
  layers: string[];
  /** Layers that differ from the version it was painted from. */
  changed?: string[] | undefined;
  metrics?: Record<string, unknown> | undefined;
  /** How it reads, as the Critic estimated. */
  composition?: Composition | undefined;
  findings: Finding[];
}

function gazeBlock({ path, rest, problems = [] }: Composition): string {
  return `How the eye moves, as the Critic estimates: ${path.map((p) => p.what).join(" -> ")}${rest === undefined ? "" : `; it rests at: ${rest}`}
${problems.length === 0 ? "" : `Composition problems it saw: ${problems.join(" / ")}\n`}`;
}

export function requirementsPrompt(input: {
  brief: string;
  plan?: Plan | undefined;
  /** The round about to be painted. */
  iteration: number;
  maxIterations: number;
  versions: PlannerVersion[];
  /** The person picked the version, so there is nothing to choose. */
  pickedByPerson: boolean;
  /** How the newest version compared with the one it was painted from. */
  comparison?: { verdict: string; reasons: string[] } | undefined;
  /** How the requirements behind the current version went. */
  checked: { requirement: Requirement; result: string; evidence: string }[];
  /** What a person asked for earlier on the way to the current version. */
  requests: string[];
  size?: SizeLimits;
  imageLabels: string[];
}): string {
  const two = input.versions.length > 1;
  const versions = input.versions.map((v) => {
    const findings =
      v.findings.length === 0
        ? "none; set requirements from the brief and the plan"
        : `\n${v.findings
            .map((f) => {
              const who = f.id.startsWith("r")
                ? `open requirement${f.by === "person" ? " from the person" : ""}`
                : f.by === "person"
                  ? "the person"
                  : `the Critic${f.layer === undefined ? "" : `, layer ${f.layer}`}${f.aspect === undefined ? "" : `, ${f.aspect}`}`;
              return `- ${f.id} (${who}): ${f.text}${problemNote(f)}`;
            })
            .join("\n")}`;
    return `Version "${v.key}"${v.score === undefined ? "" : `, scored ${v.score}`}:
Layers, back to front: ${v.layers.join(", ")}${v.changed === undefined ? "" : ` (changed last: ${v.changed.join(", ") || "none"})`}
${v.metrics === undefined ? "" : `Metrics: ${JSON.stringify(v.metrics)}\n`}${v.composition === undefined ? "" : gazeBlock(v.composition)}Findings to decide on${two ? ` if you pick "${v.key}"` : ""}: ${findings}`;
  });
  const compared =
    input.comparison === undefined
      ? ""
      : `The Critic compared "current" with the version it was painted from: ${input.comparison.verdict}. ${input.comparison.reasons.join(" / ")}\n`;
  const choice = two
    ? `Choose the version to paint from in "base", with a short "baseReason". "previous" is the version "current" was
painted from; go back to it only when that is a better start. Then decide on the findings of the version you picked, and only those.`
    : input.pickedByPerson
      ? `The person picked this version to paint from.`
      : `The next version is painted from "current".`;
  return `Brief: ${input.brief}
${input.plan === undefined ? "" : `${planBlock(input.plan)}\nThe plan stays as it is; its layers must stay.\n`}${requestsBlock(input.requests)}Round ${input.iteration} of ${input.maxIterations}.
${sizeLine(input.size ?? {})}
${versions.join("\n\n")}

${compared}${
  input.checked.length === 0
    ? ""
    : `Requirements behind "current" and how they went:
${input.checked.map((c) => `- ${c.requirement.id} (${c.requirement.priority}): ${c.requirement.statement} -> ${c.result}: ${c.evidence}`).join("\n")}
`
}${choice}
Images attached: ${input.imageLabels.length > 0 ? input.imageLabels.join(", ") : "none (decide from the findings and metrics)"}
Return the requirements JSON.`;
}
