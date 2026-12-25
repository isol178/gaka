// Before each revision the Planner turns findings into requirements, as in software development:
// a finding is a symptom the Critic or a person saw, a need is what is really wanted behind it, and
// a requirement is a checkable condition the next version must meet. The Painter decides how to
// paint it, and the Critic then checks each requirement (ADR 0006). The harness numbers findings
// and requirements, so each one can be followed through a run.
import { extractJson } from "@gaka/dsl";
import { Ajv2020 } from "ajv/dist/2020.js";
import schema from "../schema/requirements.schema.json" with { type: "json" };
import type { Critique } from "./critique.ts";

export const REQUIREMENTS_SCHEMA = schema;

/** Requirements one revision may carry, not counting those that come from a person. */
export const MAX_REQUIREMENTS = 3;
/** Misses in a row after which a requirement cannot simply be asked for again. */
export const MAX_MISSES = 2;

/** Something the Planner has to decide on before a revision. */
export interface Finding {
  /** critic-N or person-N, or rN for a requirement an earlier revision left open. */
  id: string;
  /** Who it comes from in the end. A person's findings can be neither put off nor turned down. */
  by: "critic" | "person";
  text: string;
  /** The layer the Critic named. */
  layer?: string;
}

export interface Need {
  id: string;
  need: string;
  from: string[];
}

export interface Requirement {
  id: string;
  need: string;
  priority: "must" | "should";
  statement: string;
  check: string;
  layers: string[];
  /** Set when it comes from something a person asked for. */
  person?: true;
}

export interface Triage {
  finding: string;
  decision: "adopt" | "defer" | "reject";
  reason?: string;
}

/** The Critic's answer about one requirement. */
export interface Check {
  id: string;
  result: "met" | "partly" | "unmet";
  evidence: string;
}

/** What the Planner decided for one revision, kept in the record. */
export interface Definition {
  /** The findings it was shown for the version it picked. */
  findings: Finding[];
  baseReason?: string;
  needs: Need[];
  requirements: Requirement[];
  keep: string[];
  triage: Triage[];
  /** Calls the Planner needed, and why earlier replies were turned down. */
  attempts: number;
  rejected: string[][];
}

/** Kept instead of a Definition when the Planner gave none: the Critic's fixes were used as they are. */
export interface FailedDefinition {
  failed: "refused" | "invalid_output";
  attempts: number;
  rejected: string[][];
}

/** A requirement as the run knows it: its newest wording, and how it went. */
export interface TrackedRequirement {
  requirement: Requirement;
  /** Checks in a row that did not find it met, since it was last reworded. */
  misses: number;
  last?: Check;
}

interface Reply {
  base?: "current" | "previous";
  baseReason?: string;
  needs: Need[];
  requirements: (Omit<Requirement, "id" | "person"> & { id?: string })[];
  keep: string[];
  triage: Triage[];
}

const validate = new Ajv2020({ allErrors: true }).compile<Reply>(schema);

/** Drops keys set to null: some models write out the ones they do not need that way. */
function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, withoutNulls(v)]),
  );
}

const sameText = (a: string, b: string) =>
  a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

export interface DefinitionContext {
  /** What has to be decided on, for each version that may be picked. */
  findings: { current: Finding[]; previous?: Finding[] };
  /** Every requirement of the run so far, by id. */
  known: ReadonlyMap<string, TrackedRequirement>;
  /** Whether a person sent something new; it can then replace what they asked for earlier. */
  newRequest: boolean;
}

export type ParsedDefinition = Omit<Definition, "attempts" | "rejected"> & {
  base: "current" | "previous";
};

/** Reads the Planner's reply and checks what the schema cannot: every finding is dealt with. */
export function parseDefinition(ctx: DefinitionContext) {
  return (
    text: string,
  ): { ok: true; value: ParsedDefinition } | { ok: false; errors: string[] } => {
    const json = extractJson(text);
    if (!json.ok) return { ok: false, errors: [json.error] };
    const reply = withoutNulls(json.value);
    if (!validate(reply)) {
      return {
        ok: false,
        errors: (validate.errors ?? []).map((e) => `${e.instancePath || "(root)"}: ${e.message}`),
      };
    }
    const base = reply.base ?? "current";
    const findings = ctx.findings[base];
    if (findings === undefined)
      return { ok: false, errors: ['/base: only "current" is offered this time'] };
    const errors: string[] = [];
    if (reply.base === undefined && ctx.findings.previous !== undefined)
      errors.push('/base: pick "current" or "previous"');

    const byId = new Map(findings.map((f) => [f.id, f]));
    const decided = new Map<string, Triage>();
    reply.triage.forEach((t, i) => {
      const f = byId.get(t.finding);
      if (f === undefined) errors.push(`/triage/${i}: there is no finding '${t.finding}'`);
      else if (decided.has(t.finding)) errors.push(`/triage/${i}: '${t.finding}' appears twice`);
      else {
        decided.set(t.finding, t);
        if (t.decision !== "adopt" && !t.reason?.trim())
          errors.push(`/triage/${i}: give a reason to ${t.decision} '${t.finding}'`);
        // A later request may contradict what is still open from an earlier one.
        const replaced =
          t.decision === "reject" && ctx.newRequest && !t.finding.startsWith("person-");
        if (f.by === "person" && t.decision !== "adopt" && !replaced)
          errors.push(`/triage/${i}: '${t.finding}' comes from the person and must be adopted`);
      }
    });
    for (const f of findings) {
      if (!decided.has(f.id)) errors.push(`/triage: no decision for '${f.id}'`);
    }

    const needs = new Map<string, Need>();
    reply.needs.forEach((n, i) => {
      if (needs.has(n.id)) errors.push(`/needs/${i}/id: '${n.id}' appears twice`);
      needs.set(n.id, n);
      for (const id of n.from) {
        if (!byId.has(id)) errors.push(`/needs/${i}/from: there is no finding '${id}'`);
        else if (decided.has(id) && decided.get(id)?.decision !== "adopt")
          errors.push(`/needs/${i}/from: '${id}' is not adopted in "triage"`);
      }
      if (n.from.length === 0 && [...decided.values()].some((t) => t.decision === "adopt"))
        errors.push(`/needs/${i}/from: name the findings this need comes from`);
      if (!reply.requirements.some((r) => r.need === n.id))
        errors.push(`/needs/${i}: no requirement serves '${n.id}'`);
    });
    for (const t of decided.values()) {
      if (t.decision === "adopt" && !reply.needs.some((n) => n.from.includes(t.finding)))
        errors.push(`/triage: '${t.finding}' is adopted but no need comes from it`);
    }

    let next = ctx.known.size + 1;
    const used = new Set<string>();
    const requirements = reply.requirements.map((r, i): Requirement => {
      const from = needs.get(r.need)?.from ?? [];
      if (!needs.has(r.need)) errors.push(`/requirements/${i}/need: there is no need '${r.need}'`);
      if (r.id !== undefined && !(byId.has(r.id) && ctx.known.has(r.id)))
        errors.push(
          `/requirements/${i}/id: no open requirement '${r.id}'; leave "id" out for new ones`,
        );
      else if (r.id !== undefined && !from.includes(r.id))
        errors.push(`/requirements/${i}/id: need '${r.need}' must name '${r.id}' in "from"`);
      // The same words again are the same requirement, whether or not the reply says so.
      const known =
        r.id === undefined
          ? [...ctx.known.values()].find((k) => sameText(k.requirement.statement, r.statement))
          : ctx.known.get(r.id);
      if (known && known.misses >= MAX_MISSES && !isReworded(known.requirement, r))
        errors.push(
          `/requirements/${i}: '${known.requirement.id}' was missed ${known.misses} times in a row; split it, change the condition, or drop it`,
        );
      const id = known?.requirement.id ?? `r${next++}`;
      if (used.has(id)) errors.push(`/requirements/${i}: '${id}' appears twice`);
      used.add(id);
      const person = from.some((f) => byId.get(f)?.by === "person");
      if (person && r.priority !== "must")
        errors.push(`/requirements/${i}/priority: it comes from the person, so it is a "must"`);
      const { need, priority, statement, check, layers } = r;
      return { id, need, priority, statement, check, layers, ...(person ? { person } : {}) };
    });
    const own = requirements.filter((r) => !r.person).length;
    if (own > MAX_REQUIREMENTS)
      errors.push(
        `/requirements: ${own} requirements; at most ${MAX_REQUIREMENTS} besides the person's. Defer the least important findings`,
      );
    if (errors.length > 0) return { ok: false, errors };
    return {
      ok: true,
      value: {
        base,
        findings,
        ...(reply.baseReason !== undefined ? { baseReason: reply.baseReason } : {}),
        needs: reply.needs,
        requirements,
        keep: reply.keep,
        triage: reply.triage,
      },
    };
  };
}

function isReworded(
  a: Pick<Requirement, "statement" | "check">,
  b: Pick<Requirement, "statement" | "check">,
): boolean {
  return !sameText(a.statement, b.statement) || !sameText(a.check, b.check);
}

/** Problems with the Critic's checks: each requirement is answered once, and "done" agrees with them. */
export function checkErrors(
  requirements: Requirement[],
  critique: Pick<Critique, "checks" | "done">,
): string[] {
  const checks = critique.checks ?? [];
  const errors: string[] = [];
  for (const r of requirements) {
    const n = checks.filter((c) => c.id === r.id).length;
    if (n !== 1) errors.push(`/checks: answer '${r.id}' exactly once`);
  }
  for (const c of checks) {
    if (!requirements.some((r) => r.id === c.id))
      errors.push(`/checks: there is no requirement '${c.id}'`);
  }
  const missed = requirements.filter(
    (r) => r.priority === "must" && checks.some((c) => c.id === r.id && c.result !== "met"),
  );
  if (critique.done && missed.length > 0)
    errors.push(
      `/done: cannot be true while these must requirements are not met: ${missed.map((r) => r.id).join(", ")}`,
    );
  return errors;
}

/** Notes how a revision's requirements went, for the Planner's next call. */
export function track(
  known: Map<string, TrackedRequirement>,
  requirements: Requirement[],
  checks: Check[],
): void {
  for (const requirement of requirements) {
    const before = known.get(requirement.id);
    const misses =
      before === undefined || isReworded(before.requirement, requirement) ? 0 : before.misses;
    const last = checks.find((c) => c.id === requirement.id);
    known.set(requirement.id, {
      requirement,
      misses: last?.result === "met" ? 0 : misses + 1,
      ...(last !== undefined ? { last } : {}),
    });
  }
}

/** What is still to be dealt with once a revision is judged: put-off findings and open requirements. */
export function stillOpen(
  definition: Definition,
  checks: Check[],
): { deferred: Finding[]; open: string[] } {
  const put = definition.findings.filter(
    (f) => definition.triage.find((t) => t.finding === f.id)?.decision === "defer",
  );
  const isRequirement = (f: Finding) => /^r\d+$/.test(f.id);
  const unmet = definition.requirements
    .map((r) => r.id)
    .filter((id) => checks.find((c) => c.id === id)?.result !== "met");
  return {
    deferred: put.filter((f) => !isRequirement(f)),
    open: [...new Set([...put.filter(isRequirement).map((f) => f.id), ...unmet])],
  };
}

/** An open requirement as a finding, with how its last check went. */
export function openFinding(t: TrackedRequirement): Finding {
  const { requirement: r, last, misses } = t;
  const how =
    last === undefined
      ? ""
      : ` [last check: ${last.result}, ${last.evidence}; missed ${misses} time${misses === 1 ? "" : "s"} in a row]`;
  return {
    id: r.id,
    by: r.person ? "person" : "critic",
    text: `${r.statement} (check: ${r.check})${how}`,
  };
}

/** The layers a revision is expected to change, in the form isLargeChange reads. */
export function expectedChanges(requirements: Requirement[]): Critique["fixes"] {
  return requirements.flatMap((r) =>
    r.layers.map((layer) => ({ layer, instruction: r.statement })),
  );
}

/** One requirement on one line, for a person. */
export function requirementLine(r: Requirement): string {
  const must = r.priority === "must" ? "必須" : "できれば";
  return `${r.id}（${must}）: ${r.statement}`;
}
