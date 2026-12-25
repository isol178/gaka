// Comparison with the version a revision was painted from ("previous" below): the Critic sees both and says which fits the brief better.
// It is asked twice with the images swapped, and only a pick that survives the swap counts, so a
// habit of preferring the image shown first (or second) ends in a tie instead of a verdict. In a
// trial with gemini-4-carbon (2026-12-25), one close pair went 4 of 4 to a painting shown second but
// 1 of 4 to the same painting shown first; a clearer pair barely moved (5 of 5 and 4 of 5). The
// result is recorded and shown. "worse" makes the harness ask a person which version to go on from
// when someone is at the terminal; it never stops a run or brings an earlier version back by itself.
import { extractJson } from "@gaka/dsl";
import { Ajv2020 } from "ajv/dist/2020.js";
import schema from "../schema/comparison.schema.json" with { type: "json" };

type Version = "previous" | "current";

export interface ComparisonVote {
  /** The version shown as the first image. */
  first: Version;
  pick: Version | "same";
  reason: string;
}

export interface Comparison {
  /** Whether the current version is better than the one it was painted from; "failed" without two answers. */
  verdict: "better" | "worse" | "tie" | "failed";
  /** Empty for a tie between two identical pictures, which the Critic is not asked about. */
  votes: ComparisonVote[];
  /** Why the comparison failed. */
  error?: string;
}

export const COMPARISON_LABEL: Record<Comparison["verdict"], string> = {
  better: "良くなった",
  worse: "悪くなった",
  tie: "引き分け",
  failed: "比較できず",
};

interface Reply {
  better: "first" | "second" | "same";
  reason: string;
}

const validate = new Ajv2020({ allErrors: true }).compile<Reply>(schema);

/** Parses one reply, given which version was shown first. */
export function parseVote(first: Version) {
  return (text: string): { ok: true; value: ComparisonVote } | { ok: false; errors: string[] } => {
    const json = extractJson(text);
    if (!json.ok) return { ok: false, errors: [json.error] };
    if (!validate(json.value)) {
      return {
        ok: false,
        errors: (validate.errors ?? []).map((e) => `${e.instancePath || "(root)"}: ${e.message}`),
      };
    }
    const { better, reason } = json.value;
    const second: Version = first === "previous" ? "current" : "previous";
    const pick = better === "same" ? "same" : better === "first" ? first : second;
    return { ok: true, value: { first, pick, reason } };
  };
}

/** Both votes must name the same version; anything else is a tie. */
export function verdictOf(votes: ComparisonVote[]): Comparison["verdict"] {
  if (votes.length < 2) return "failed";
  if (votes.every((v) => v.pick === "current")) return "better";
  if (votes.every((v) => v.pick === "previous")) return "worse";
  return "tie";
}
