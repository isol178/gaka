import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CapabilityProfile,
  estimateImageTokens,
  type ImageInput,
  pngSize,
} from "./model/types.ts";
import { OBSERVER_DIR } from "./paths.ts";

/**
 * Observation conditions from the concept's MVP comparison (section 13):
 *   A: full image every time (baseline)
 *   B: thumbnail + numeric metrics
 *   C: B + changed-region crop + critic-requested focus crop
 *   numeric: metrics only (used automatically when the critic cannot see images)
 */
export type ObservationCondition = "A" | "B" | "C" | "numeric";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Observation {
  metrics: Record<string, unknown>;
  images: ImageInput[];
  /** Images that were prepared but dropped to stay within the image-token budget. */
  dropped: string[];
  imageTokens: number;
}

function observerCli(args: string[]): unknown {
  const r = spawnSync(
    "uv",
    ["run", "--quiet", "--project", OBSERVER_DIR, "gaka-observe", ...args],
    {
      encoding: "utf8",
    },
  );
  if (r.status !== 0) {
    throw new Error(
      `gaka-observe ${args[0]} failed (${r.status}): ${r.stderr || r.error?.message}`,
    );
  }
  return JSON.parse(r.stdout);
}

/** A longer side below this many pixels shows a Painter too little to be worth sending. */
const MIN_VIEW_SIDE = 256;

/**
 * The current painting for a Painter about to revise it: at full size, or scaled down to what the
 * budget allows (labelled "current-reduced"). Nothing when the Painter cannot see images or the
 * budget leaves too small a picture. It does not depend on the observation condition, which is
 * about what the Critic sees: one image costs little next to a Painter's reply, and small flaws (a
 * hard edge, a stray line) are lost in a thumbnail.
 */
export function painterView(
  png: Buffer,
  profile: CapabilityProfile,
  imageTokenBudget: number,
): ImageInput[] {
  return fitted("current", png, profile, imageTokenBudget);
}

/**
 * The versions a Planner may choose between, all at the same scale so neither looks finer. When
 * there is no room for two, only the first; the words and metrics still describe the other.
 */
export function plannerViews(
  versions: { label: string; png: Buffer }[],
  profile: CapabilityProfile,
  imageTokenBudget: number,
): ImageInput[] {
  const share = Math.floor(imageTokenBudget / versions.length);
  const views = versions.flatMap((v) => fitted(v.label, v.png, profile, share));
  const [first] = versions;
  if (views.length === versions.length || first === undefined) return views;
  return fitted(first.label, first.png, profile, imageTokenBudget);
}

/** The image at full size, or scaled down to the budget; nothing when that would be too small. */
function fitted(
  label: string,
  png: Buffer,
  profile: CapabilityProfile,
  imageTokenBudget: number,
): ImageInput[] {
  if (!profile.vision) return [];
  const cost = estimateImageTokens(profile, png);
  if (cost <= imageTokenBudget) return [{ label, png }];
  const { width, height } = pngSize(png);
  // A little under the exact ratio, so rounding the sides never goes over.
  const side = Math.floor(Math.max(width, height) * Math.sqrt(imageTokenBudget / cost) * 0.99);
  if (side < MIN_VIEW_SIDE) return [];
  const dir = mkdtempSync(join(tmpdir(), "gaka-observe-"));
  try {
    const [full, small] = [join(dir, "full.png"), join(dir, "small.png")];
    writeFileSync(full, png);
    observerCli(["thumbnail", full, small, "--max-side", String(side)]);
    const reduced = readFileSync(small);
    const fits = estimateImageTokens(profile, reduced) <= imageTokenBudget;
    return fits ? [{ label: `${label}-reduced`, png: reduced }] : [];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface ObserveInput {
  png: Buffer;
  previousPng?: Buffer | undefined;
  focus?: Box | undefined;
  condition: ObservationCondition;
  criticProfile: CapabilityProfile;
  imageTokenBudget: number;
  /** Also prepare the picture in three tones, to judge composition by. */
  tones?: boolean;
}

interface ObserverResult {
  metrics: Record<string, unknown>;
  thumbnail?: string;
  tones?: string;
  focus?: string;
  changed_region?: Box | null;
  changed?: string;
}

export function observe(input: ObserveInput): Observation {
  const dir = mkdtempSync(join(tmpdir(), "gaka-observe-"));
  try {
    const cur = join(dir, "current.png");
    writeFileSync(cur, input.png);
    const args = ["observe", cur, join(dir, "views")];
    const c = input.condition;
    if (c === "B" || c === "C") args.push("--thumbnail", "--max-side", "256");
    if (c !== "numeric" && input.tones) args.push("--tones");
    if (c === "C" && input.focus) {
      const { x, y, w, h } = input.focus;
      args.push("--focus", ...[x, y, w, h].map(String));
    }
    if (c === "C" && input.previousPng) {
      const prev = join(dir, "previous.png");
      writeFileSync(prev, input.previousPng);
      args.push("--previous", prev);
    }
    // One process per observation: uv and the numpy/Pillow import dominate each spawn's cost.
    const r = observerCli(args) as ObserverResult;
    const metrics = r.metrics;
    if (r.changed_region !== undefined) metrics.changed_region = r.changed_region;

    // Candidate images in priority order; the budget decides how many are actually shown.
    const candidates: ImageInput[] = [];
    if (c === "A") candidates.push({ label: "full", png: input.png });
    if (r.thumbnail) candidates.push({ label: "thumbnail", png: readFileSync(r.thumbnail) });
    if (r.focus) candidates.push({ label: "focus", png: readFileSync(r.focus) });
    if (r.changed) candidates.push({ label: "changed", png: readFileSync(r.changed) });

    const images: ImageInput[] = [];
    const dropped: string[] = [];
    let spent = 0;
    for (const img of candidates) {
      const cost = estimateImageTokens(input.criticProfile, img.png);
      if (spent + cost <= input.imageTokenBudget) {
        images.push(img);
        spent += cost;
      } else {
        dropped.push(img.label);
      }
    }
    // An extra, so it goes first: shown only when everything else fitted.
    if (r.tones) {
      const png = readFileSync(r.tones);
      const cost = estimateImageTokens(input.criticProfile, png);
      if (dropped.length === 0 && spent + cost <= input.imageTokenBudget) {
        images.push({ label: "tones", png });
        spent += cost;
      } else dropped.push("tones");
    }
    return { metrics, images, dropped, imageTokens: spent };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
