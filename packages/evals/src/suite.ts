import { readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { type Aspect, REPO_ROOT, type SessionStatus } from "@gaka/harness";
import { Ajv2020 } from "ajv/dist/2020.js";
import schema from "../../../evals/schema/suite.schema.json" with { type: "json" };

export type Tier = "deterministic" | "replay" | "live";
type Canvas = { width: number; height: number; seed: number };
type Condition = "A" | "B" | "C";

/** Who plays which role in a live session, and what the loop asks of them. */
export interface LivePair {
  planner?: string;
  painter: string;
  critic: string;
  composition?: boolean;
  requirements?: boolean;
}

export type Case =
  | { id: string; kind: "schema"; dir: string; expect: "valid" | "invalid" }
  | { id: string; kind: "render-determinism"; painting: string }
  | { id: string; kind: "metrics"; painting: string; expect: Record<string, [number, number]> }
  | {
      id: string;
      kind: "replay-session";
      brief: string;
      cassette: string;
      condition: Condition;
      painter?: string;
      critic?: string;
      canvas?: Canvas;
      maxIterations?: number;
      maxRetries?: number;
      imageTokenBudget?: number;
      targetScore?: number;
      budgetUsd?: number;
      from?: string;
      note?: string;
      notes?: (string | { text?: string; base?: number; before?: number })[];
      chosenVersions?: number[];
      requirements?: boolean;
      composition?: boolean;
      scripts?: boolean;
      style?: string;
      maxLayers?: number;
      maxOps?: number;
      compare?: boolean;
      planReviews?: { verdict: "approve" | "reject" | "revise"; note?: string }[];
      /** A person stops the run once this iteration has ended (0: before the plan). */
      stopAfter?: number;
      expect: {
        status?: SessionStatus;
        planned?: boolean;
        iterations?: number;
        planRounds?: number;
        maxRetries?: number;
        minFinalScore?: number;
        maxImageTokens?: number;
        imagesShownLast?: string[];
        changedLayersLast?: string[];
        finalLayers?: string[];
        pastEdges?: string[][];
        painterImagesLast?: string[];
        comparisonLast?: string;
        bases?: (number | null)[];
        requirements?: (string[] | "none" | "failed")[];
        openFindingsLast?: string[];
        plannedFocus?: boolean;
        plannedGaze?: string[];
        aspectsLast?: (string | null)[];
        gaze?: (string[] | null)[];
        finalIteration?: number | null;
        notesLast?: string[];
      };
    }
  | {
      id: string;
      kind: "live-session";
      brief: string;
      pairs: LivePair[];
      judge?: string;
      conditions: Condition[];
      repeats?: number;
      canvas?: Canvas;
      maxIterations?: number;
      maxRetries?: number;
      imageTokenBudget?: number;
    }
  | {
      id: string;
      kind: "critic-probe";
      painting: string;
      brief: string;
      critics: string[];
      /** The aspects that name the problem put in on purpose. Without them the painting has none. */
      problem?: Aspect[];
      repeats?: number;
      maxRetries?: number;
      imageTokenBudget?: number;
    };

export interface Suite {
  id: string;
  tier: Tier;
  description: string;
  /** Left out of a run that names no suite: an experiment would use up the budget of the rest. */
  onlyWhenNamed?: boolean;
  cases: Case[];
}

const validate = new Ajv2020({ allErrors: true }).compile<Suite>(schema);

export const SUITES_DIR = join(REPO_ROOT, "evals/suites");

export function repoPath(p: string): string {
  return isAbsolute(p) ? p : join(REPO_ROOT, p);
}

export function loadSuite(path: string): Suite {
  const value: unknown = JSON.parse(readFileSync(repoPath(path), "utf8"));
  if (!validate(value)) {
    const msg = (validate.errors ?? []).map((e) => `${e.instancePath} ${e.message}`).join("; ");
    throw new Error(`${path}: invalid suite: ${msg}`);
  }
  const ids = value.cases.map((c) => c.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) throw new Error(`${path}: duplicate case id '${dup}'`);
  return value;
}

/** The suites of a run that names none. */
export function defaultSuites(): Suite[] {
  return readdirSync(SUITES_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => loadSuite(join(SUITES_DIR, f)))
    .filter((s) => !s.onlyWhenNamed);
}
