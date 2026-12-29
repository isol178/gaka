import { describe, expect, it } from "vitest";
import {
  type RunDetail,
  type RunSummary,
  runSession,
  ScriptedAdapter,
  type SessionRecord,
  usageOfCalls,
} from "../src/index.ts";
import {
  activeRole,
  callsOf,
  filterRuns,
  lineageOf,
  modelsIn,
  roleMessages,
  stateLabel,
  usageByRole,
  versionsOf,
} from "../src/serve/app/model.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

async function plannedRun(): Promise<SessionRecord> {
  const c = cassette("requirements-planner-goes-back");
  const p = profile("scripted-priced");
  return runSession({
    brief: "A quiet mountain lake at dawn",
    canvas: CANVAS,
    planner: new ScriptedAdapter(p, c.planner ?? []),
    painter: new ScriptedAdapter(p, c.painter),
    critic: new ScriptedAdapter(p, c.critic),
    requirements: true,
    compare: true,
    maxIterations: 5,
    maxRetries: 2,
    observation: "B",
    imageTokenBudget: 4000,
  });
}

function summary(name: string, extra: Partial<RunSummary> = {}): RunSummary {
  return {
    name,
    brief: null,
    state: null,
    running: false,
    iterations: null,
    finalScore: null,
    models: null,
    spentUsd: null,
    budgetUsd: null,
    image: null,
    parent: null,
    updatedAt: "2026-12-25T00:00:00.000Z",
    ...extra,
  };
}

describe("the atelier's roles", () => {
  it("marks the role that is being asked now, and none between calls", () => {
    expect(activeRole("planning")).toBe("planner");
    expect(activeRole("defining")).toBe("planner");
    expect(activeRole("painting")).toBe("painter");
    expect(activeRole("critiquing")).toBe("critic");
    expect(activeRole("choosing_final")).toBeUndefined();
    expect(activeRole("done")).toBeUndefined();
    expect(activeRole(undefined)).toBeUndefined();
  });

  it("shows what each role handed on, in the order it happened", async () => {
    const record = await plannedRun();
    const messages = roleMessages(record.plan, record.iterations);
    expect(messages[0]).toMatchObject({ role: "planner", title: "計画" });
    expect(messages[0]?.iteration).toBeUndefined();
    // Per version: the Planner's requirements (from the second on), then the Painter, then the Critic.
    const order = messages.slice(1).map((m) => `${m.iteration}:${m.role}`);
    expect(order).toEqual([
      "1:painter",
      "1:critic",
      "2:planner",
      "2:painter",
      "2:critic",
      "3:planner",
      "3:painter",
      "3:critic",
    ]);
    const third = messages.filter((m) => m.iteration === 3);
    expect(third[0]?.lines.some((l) => l.startsWith("r2:"))).toBe(true);
    expect(third[1]?.lines).toContain("描いたレイヤー: water");
    expect(third[1]?.lines).toContain("反復 1 から描き直した");
    expect(third[2]?.lines.some((l) => l.startsWith("前の版との比較:"))).toBe(true);
  });

  it("adds up each role's calls and prices them at the recorded price", async () => {
    const record = await plannedRun();
    const usage = usageByRole(record.calls ?? [], record.models);
    const totals = usageOfCalls(record.calls ?? []);
    expect(usage.map((u) => u.role)).toEqual(["planner", "painter", "critic"]);
    for (const u of usage) {
      expect(u.inputTokens).toBe(totals[u.role].inputTokens);
      expect(u.outputTokens).toBe(totals[u.role].outputTokens);
      // scripted-priced costs $1 per million tokens either way.
      expect(u.costUsd).toBeCloseTo((u.inputTokens + u.outputTokens) / 1_000_000, 12);
      expect(u.model).toBe("scripted-priced（scripted）");
    }
    expect(usageByRole([], undefined)).toEqual([]);
  });

  it("follows the newest files while a run goes, and its record once it ended", async () => {
    const record = await plannedRun();
    const running: RunDetail = {
      summary: summary("a", { running: true }),
      record: null,
      progress: null,
      files: [],
    };
    const files = record.iterations.slice(0, 2);
    expect(versionsOf(running, files)).toBe(files);
    expect(callsOf(running).calls).toEqual([]);
    const ended: RunDetail = { ...running, summary: summary("a"), record };
    expect(versionsOf(ended, files)).toBe(record.iterations);
    expect(callsOf(ended)).toEqual({ calls: record.calls, models: record.models });
  });
});

describe("the history", () => {
  const runs = [
    summary("2026-12-25T01", {
      brief: "A quiet lake",
      state: "done",
      models: { planner: "a", painter: "b", critic: "c" },
    }),
    summary("2026-12-25T02", {
      brief: "Night sea",
      state: "painting",
      models: { painter: "b", critic: "d" },
      parent: { run: "runs/2026-12-25T01", iteration: 2 },
    }),
    summary("2026-12-25T03", { brief: null, state: null }),
  ];

  it("names every state in words, and says when it is not known", () => {
    expect(stateLabel("done")).toBe("完成");
    expect(stateLabel("painting")).toBe("描いています");
    expect(stateLabel("interrupted")).toBe("途中で止まりました");
    expect(stateLabel(null)).toBe("記録なし");
  });

  it("filters by words in the brief, a model any role used and the state", () => {
    const names = (f: Parameters<typeof filterRuns>[1]) => filterRuns(runs, f).map((r) => r.name);
    expect(names({ text: "", model: "", state: "" })).toHaveLength(3);
    expect(names({ text: "LAKE", model: "", state: "" })).toEqual(["2026-12-25T01"]);
    expect(names({ text: "", model: "b", state: "" })).toEqual(["2026-12-25T01", "2026-12-25T02"]);
    expect(names({ text: "", model: "", state: "painting" })).toEqual(["2026-12-25T02"]);
    expect(modelsIn(runs)).toEqual(["a", "b", "c", "d"]);
  });

  it("traces where a run branched from and what branched from it", () => {
    expect(lineageOf("2026-12-25T02", runs)).toEqual({ parent: "2026-12-25T01", children: [] });
    expect(lineageOf("2026-12-25T01", runs)).toEqual({ parent: null, children: ["2026-12-25T02"] });
    const gone = [summary("x", { parent: { run: "runs/deleted", iteration: 1 } })];
    expect(lineageOf("x", gone).parent).toBeNull();
  });
});
