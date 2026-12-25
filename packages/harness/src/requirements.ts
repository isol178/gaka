// Before each revision the Planner turns findings into requirements, as in software development:
// a finding is a symptom the Critic or a person saw, a need is what is really wanted behind it, and
// a requirement is a checkable condition the next version must meet. The Painter decides how to
// paint it, and the Critic then checks each requirement (ADR 0006). The harness numbers findings
// and requirements, so each one can be followed through a run.
import { extractJson } from "@gaka/dsl";
import { Ajv2020 } from "ajv/dist/2020.js";
import schema from "../schema/requirements.schema.json" with { type: "json" };
import type { Critique, Fix } from "./critique.ts";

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
  /** The layer the Critic named, and what it said about the problem beyond its suggested fix. */
  layer?: string;
  aspect?: Fix["aspect"];
  where?: Fix["where"];
  problem?: Fix["problem"];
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
  failed: "refused" | "invalid_output" | "error";
  /** What went wrong with the call, for "error". */
  error?: string;
  attempts: number;
  rejected: string[][];
}

/** A requirement a version does not meet, as it stood when that version was judged. */
export interface OpenRequirement {
  requirement: Requirement;
  /** Checks in a row that did not find it met, since it was last reworded. */
  misses: number;
  last?: Check;
}

/** What a version leaves to later rounds. Each version has its own, so going back restores it. */
export interface Unsettled {
  /** Findings put off, and a person's requests the Planner has not turned into requirements yet. */
  deferred: Finding[];
  open: OpenRequirement[];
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
export function withoutNulls(value: unknown): unknown {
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

/** What has to be decided on if the next version is painted from this one. */
export interface Agenda {
  findings: Finding[];
  /** The open requirements among them. */
  open: OpenRequirement[];
}

export interface DefinitionContext {
  current: Agenda;
  /** Set when the Planner may go back to the version before. */
  previous?: Agenda;
  /** The highest requirement number used so far in the run. */
  lastNumber: number;
}

/** The number in an id such as critic-3 or r12. */
export const numberOf = (id: string): number =>
  Number(id.slice(id.lastIndexOf("-") + 1).replace(/^r/, "")) || 0;

/**
 * Whether a person asked for something else after this. A request that is not a requirement yet is
 * newer than every requirement; between two requests the number tells.
 */
function mayBeReplaced(f: Finding, findings: Finding[]): boolean {
  return findings.some(
    (o) =>
      o.id.startsWith("person-") &&
      (!f.id.startsWith("person-") || numberOf(o.id) > numberOf(f.id)),
  );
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
    const agenda = ctx[base];
    if (agenda === undefined)
      return { ok: false, errors: ['/base: only "current" is offered this time'] };
    const { findings, open } = agenda;
    const errors: string[] = [];
    if (reply.base === undefined && ctx.previous !== undefined)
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
        // A later request may contradict an earlier one.
        const replaced = t.decision === "reject" && mayBeReplaced(f, findings);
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

    let next = ctx.lastNumber + 1;
    const used = new Set<string>();
    const requirements = reply.requirements.map((r, i): Requirement => {
      const from = needs.get(r.need)?.from ?? [];
      if (!needs.has(r.need)) errors.push(`/requirements/${i}/need: there is no need '${r.need}'`);
      if (r.id !== undefined && !open.some((o) => o.requirement.id === r.id))
        errors.push(
          `/requirements/${i}/id: no open requirement '${r.id}'; leave "id" out for new ones`,
        );
      else if (r.id !== undefined && !from.includes(r.id))
        errors.push(`/requirements/${i}/id: need '${r.need}' must name '${r.id}' in "from"`);
      // The same words again are the same requirement, whether or not the reply says so.
      const known = open.find((o) =>
        r.id === undefined
          ? sameText(o.requirement.statement, r.statement)
          : o.requirement.id === r.id,
      );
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

/**
 * The best that can be made of a critique whose checks stay wrong after the retries: the painting is
 * paid for and the critique itself is sound. A requirement without one clear answer counts as unmet,
 * and the painting is not called done.
 */
export function withPlainChecks(requirements: Requirement[], critique: Critique): Critique {
  const checks = requirements.map((r): Check => {
    const [answer, ...more] = (critique.checks ?? []).filter((c) => c.id === r.id);
    return answer !== undefined && more.length === 0
      ? answer
      : { id: r.id, result: "unmet", evidence: "The Critic gave no clear answer" };
  });
  return { ...critique, checks, done: false };
}

/** What is still to be dealt with once a revision is judged. `open` is what its base left open. */
export function unsettled(
  definition: Pick<Definition, "findings" | "requirements" | "triage">,
  checks: Check[],
  open: OpenRequirement[],
): Unsettled {
  const putOff = new Set(
    definition.triage.filter((t) => t.decision === "defer").map((t) => t.finding),
  );
  const missed = definition.requirements.flatMap((requirement): OpenRequirement[] => {
    const last = checks.find((c) => c.id === requirement.id);
    if (last?.result === "met") return [];
    const before = open.find((o) => o.requirement.id === requirement.id);
    const misses =
      before === undefined || isReworded(before.requirement, requirement) ? 0 : before.misses;
    return [{ requirement, misses: misses + 1, ...(last !== undefined ? { last } : {}) }];
  });
  return {
    deferred: definition.findings.filter(
      (f) => putOff.has(f.id) && !open.some((o) => o.requirement.id === f.id),
    ),
    open: [...open.filter((o) => putOff.has(o.requirement.id)), ...missed],
  };
}

/** An open requirement as a finding, with how its last check went. */
export function openFinding(t: OpenRequirement): Finding {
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
