import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CallRecord,
  costUsd,
  type Progress,
  progressWriter,
  ROLES,
  recordCostUsd,
  renderRecap,
  runSession,
  ScriptedAdapter,
  type SessionConfig,
  SessionError,
  type SessionEvent,
  type SessionRecord,
  usageOfCalls,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const BASE: Omit<SessionConfig, "painter" | "critic" | "planner"> = {
  brief: "A quiet mountain lake at dawn",
  canvas: CANVAS,
  maxIterations: 5,
  maxRetries: 2,
  observation: "B",
  imageTokenBudget: 4000,
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "gaka-usage-"));
  dirs.push(d);
  return d;
}

/** A session from a cassette, with every role on `profileId`. */
function config(name: string, extra: Partial<SessionConfig> = {}, profileId = "scripted") {
  const c = cassette(name);
  const p = profile(profileId);
  const cfg: SessionConfig = {
    ...BASE,
    painter: new ScriptedAdapter(p, c.painter),
    critic: new ScriptedAdapter(p, c.critic),
    ...extra,
  };
  if (c.planner !== undefined) cfg.planner = new ScriptedAdapter(p, c.planner);
  return cfg;
}

const callsOf = (record: SessionRecord): CallRecord[] => record.calls ?? [];

/** The attempt numbers of the calls for one purpose and iteration, in order. */
function attempts(record: SessionRecord, purpose: string, iteration?: number): number[] {
  const calls = callsOf(record).filter((c) => c.purpose === purpose);
  return calls.filter((c) => c.iteration === iteration).map((c) => c.attempt);
}

/** The iterations the calls for one purpose were for, each once, in order. */
function iterationsAsked(record: SessionRecord, purpose: string): (number | undefined)[] {
  const calls = callsOf(record).filter((c) => c.purpose === purpose);
  return [...new Set(calls.map((c) => c.iteration))];
}

function expectCallsAddUp(record: SessionRecord): void {
  expect(usageOfCalls(callsOf(record))).toEqual(record.usage);
}

describe("call records", () => {
  it("count each re-ask as its own call and add up to the usage", async () => {
    const record = await runSession(config("landscape-retry"));
    expect(record.iterations[0]?.painterAttempts).toBe(2);
    expect(attempts(record, "paint", 1)).toEqual([1, 2]);
    for (const it of record.iterations) {
      expect(attempts(record, "paint", it.index)).toHaveLength(it.painterAttempts);
      expect(attempts(record, "critique", it.index)).toHaveLength(it.criticAttempts);
    }
    const painterOnly = (c: CallRecord) => (c.role === "painter") === (c.purpose === "paint");
    expect(callsOf(record).filter((c) => !painterOnly(c))).toEqual([]);
    expectCallsAddUp(record);
  });

  it("name the plan, the requirements and the comparisons with their iterations", async () => {
    const cfg = config("requirements-planner-goes-back", { requirements: true, compare: true });
    const record = await runSession(cfg);
    expect(record.status).toBe("done");
    const plans = callsOf(record).filter((c) => c.purpose === "plan");
    expect(plans).toHaveLength(record.plannerAttempts);
    // The plan comes before any painting, so it has no iteration.
    expect(plans.filter((c) => c.role !== "planner" || "iteration" in c)).toEqual([]);

    const defined = record.iterations.filter(
      (it) => it.definition !== undefined && !("failed" in it.definition),
    );
    expect(defined.length).toBeGreaterThan(0);
    expect(iterationsAsked(record, "requirements")).toEqual(defined.map((it) => it.index));
    const requirements = callsOf(record).filter((c) => c.purpose === "requirements");
    expect(requirements.filter((c) => c.role !== "planner")).toEqual([]);

    const compared = record.iterations.filter((it) => (it.comparison?.votes.length ?? 0) > 0);
    expect(compared.length).toBeGreaterThan(0);
    expect(iterationsAsked(record, "compare")).toEqual(compared.map((it) => it.index));
    for (const it of compared) {
      const first = attempts(record, "compare", it.index).filter((a) => a === 1);
      expect(first).toHaveLength(it.comparison?.votes.length ?? 0);
    }
    expectCallsAddUp(record);
  });

  it("keep both plans when a person asks for a change to the first", async () => {
    const record = await runSession(
      config("landscape-plan-revised", {
        reviewPlan: async (_plan, round) =>
          round.round === 1
            ? { verdict: "revise", note: "Make the sky darker at the top." }
            : { verdict: "approve" },
      }),
    );
    expect(record.planReviews).toHaveLength(2);
    expect(attempts(record, "plan").length).toBeGreaterThanOrEqual(2);
    expectCallsAddUp(record);
  });

  it("leave out a call that failed, which has no usage to count", async () => {
    const record = await runSession(config("requirements-planner-error", { requirements: true }));
    const failed = record.iterations.find(
      (it) => it.definition !== undefined && "failed" in it.definition,
    );
    expect(failed).toBeDefined();
    expect(attempts(record, "requirements", failed?.index)).toEqual([]);
    expectCallsAddUp(record);
  });

  it("stay in the record a SessionError carries", async () => {
    const c = cassette("landscape-retry");
    const err = await runSession({
      ...BASE,
      painter: new ScriptedAdapter(profile("scripted"), c.painter),
      critic: {
        profile: profile("scripted"),
        async complete(): Promise<never> {
          throw new Error("HTTP 529 overloaded");
        },
      },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionError);
    const { record } = err as SessionError;
    expect(callsOf(record).length).toBeGreaterThan(0);
    expect(callsOf(record).filter((call) => call.role !== "painter")).toEqual([]);
    expectCallsAddUp(record);
  });
});

describe("models in the record", () => {
  it("keeps the profile, the model name and the price of each role that was set up", async () => {
    const record = await runSession(config("landscape-planned", {}, "scripted-priced"));
    const kept = {
      profile: "scripted-priced",
      model: "scripted",
      pricing: { inputPerMTok: 1, outputPerMTok: 1 },
    };
    expect(record.models).toEqual({ planner: kept, painter: kept, critic: kept });

    const c = cassette("landscape-retry");
    const without = await runSession({
      ...BASE,
      painter: new ScriptedAdapter(profile("scripted"), c.painter),
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
    });
    expect(without.models?.planner).toBeUndefined();
  });

  it("works out the spend at the recorded prices, as the session did", async () => {
    const limits = { budgetUsd: 100 };
    const record = await runSession(config("landscape-planned", { limits }, "scripted-priced"));
    const priced = profile("scripted-priced");
    const expected = ROLES.reduce((n, r) => n + costUsd(priced, record.usage[r]), 0);
    expect(expected).toBeGreaterThan(0);
    expect(recordCostUsd(record)).toBeCloseTo(expected, 9);
    expect(record.limits?.spentUsd).toBeCloseTo(expected, 6);
  });

  it("has no spend for a record from before the models were kept", () => {
    const zero = { inputTokens: 0, outputTokens: 0, imageTokens: 0 };
    const usage = { planner: zero, painter: zero, critic: zero };
    expect(recordCostUsd({ usage })).toBeUndefined();
  });
});

describe("usage while the session runs", () => {
  it("sends a usage event for every reply, with the spend so far", async () => {
    const events: SessionEvent[] = [];
    const onEvent = (e: SessionEvent) => {
      events.push(e);
    };
    const record = await runSession(config("landscape-planned", { onEvent }, "scripted-priced"));
    const start = events[0];
    expect(start?.type === "start" && start.models).toEqual(record.models);
    const usage = events.flatMap((e) => (e.type === "usage" ? [e] : []));
    expect(usage.map((e) => e.call)).toEqual(record.calls);
    const spent = usage.map((e) => e.spentUsd);
    expect(spent).toEqual([...spent].sort((a, b) => a - b));
    expect(spent.at(-1)).toBeCloseTo(recordCostUsd(record) ?? -1, 9);
  });

  it("keeps the calls, the models, the spend and the budget in progress.json", async () => {
    const outDir = tempDir();
    const extra = { outDir, onEvent: progressWriter(outDir), limits: { budgetUsd: 100 } };
    const record = await runSession(config("landscape-planned", extra, "scripted-priced"));
    const progress = JSON.parse(readFileSync(join(outDir, "progress.json"), "utf8")) as Progress;
    expect(progress.models).toEqual(record.models);
    expect(progress.calls).toEqual(record.calls);
    expect(progress.budgetUsd).toBe(100);
    expect(progress.spentUsd).toBeCloseTo(recordCostUsd(record) ?? -1, 6);
    const saved = JSON.parse(readFileSync(join(outDir, "session.json"), "utf8")) as SessionRecord;
    expect(saved.calls).toEqual(record.calls);
    expect(saved.models).toEqual(record.models);
  });
});

describe("the recap from session.json alone", () => {
  it("names the models and the spend that the record kept", async () => {
    const record = await runSession(config("landscape-planned", {}, "scripted-priced"));
    const md = renderRecap(JSON.parse(JSON.stringify(record)) as SessionRecord);
    const name = "scripted-priced（scripted）";
    expect(md).toContain(`- モデル: Planner ${name} / Painter ${name} / Critic ${name}`);
    expect(md).toContain(`費用: $${(recordCostUsd(record) ?? 0).toFixed(4)}`);
  });

  it("reads an old record as before, with no models and no spend", async () => {
    const record = await runSession(config("landscape-planned"));
    const { models: _models, calls: _calls, ...old } = record;
    const md = renderRecap(old);
    expect(md).not.toContain("- モデル:");
    expect(md).not.toContain("費用:");
  });
});
