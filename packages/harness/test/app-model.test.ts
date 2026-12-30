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
  compareRuns,
  estimateSpend,
  filterRuns,
  lineageOf,
  missingLines,
  modelsIn,
  needsBudget,
  profileNote,
  roleMessages,
  stateLabel,
  usageByRole,
  usageOf,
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
    imageSize: null,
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
    // Iteration 3 was painted from iteration 1, so that is what it was compared with.
    expect(third[2]?.lines.some((l) => l.startsWith("反復 1 との比較:"))).toBe(true);
    const second = messages.filter((m) => m.iteration === 2);
    expect(second.at(-1)?.lines.some((l) => l.startsWith("前の版との比較:"))).toBe(true);
  });

  it("compares the first version of a branched run with the painting it started from", async () => {
    const record = await plannedRun();
    const [first, second] = record.iterations;
    if (first === undefined || second === undefined) throw new Error("two iterations expected");
    const branched = { ...second, index: 1, base: 0 };
    const drawn = (origin?: (typeof first)["painting"] | null) =>
      roleMessages(undefined, [branched], origin === undefined ? {} : { origin }).find(
        (m) => m.role === "painter",
      )?.lines[0];
    const changed = new Set(
      second.painting.layers
        .filter(
          (l) =>
            JSON.stringify(l) !== JSON.stringify(first.painting.layers.find((x) => x.id === l.id)),
        )
        .map((l) => l.id),
    );
    expect(drawn(first.painting)).toBe(`描いたレイヤー: ${[...changed].join(", ") || "なし"}`);
    expect(drawn(null)).toBe("描いたレイヤー: 分岐元との差は不明");
    // Without a branch, version 0 is the empty canvas, so every layer was drawn.
    expect(drawn()).toBe(`描いたレイヤー: ${second.painting.layers.map((l) => l.id).join(", ")}`);
  });

  it("does not count the lines a script gave as a change: a record comes without them", async () => {
    const record = await plannedRun();
    const [first] = record.iterations;
    if (first === undefined) throw new Error("an iteration expected");
    const withScript = (more: object) => {
      const [layer, ...rest] = first.painting.layers;
      const op = { op: "script", palette: ["#ffffff"], code: ["return [];"], ...more };
      const layers = [{ ...layer, ops: [...(layer?.ops ?? []), op] }, ...rest];
      return { ...first.painting, layers } as (typeof first)["painting"];
    };
    const lineFor = (more: object) =>
      roleMessages(undefined, [{ ...first, base: 0, painting: withScript(more) }], {
        origin: withScript({ drawn: [[0, 0, 0, 0.1, 1, 1, 0.1]] }),
      }).find((m) => m.role === "painter")?.lines[0];
    expect(lineFor({})).toBe("描いたレイヤー: なし");
    expect(lineFor({ code: ["return [1];"] })).toBe(
      `描いたレイヤー: ${first.painting.layers[0]?.id}`,
    );
  });

  it("shows the requirements of the version being painted before its file is there", async () => {
    const record = await plannedRun();
    const d = record.iterations[1]?.definition;
    if (d === undefined || "failed" in d) throw new Error("requirements expected");
    const pending = { iteration: 2, ...d };
    const messages = roleMessages(record.plan, record.iterations.slice(0, 1), { pending });
    expect(messages.at(-1)).toMatchObject({
      role: "planner",
      iteration: 2,
      title: "反復 2 の要件",
    });
    // Each need comes with what the Critic had found, in words and not by its number.
    const need = messages.at(-1)?.lines.find((l) => l.startsWith("要求: "));
    expect(need).toMatch(/（指摘: .+）$/);
    expect(need).not.toContain(d.findings[0]?.id);
    // Once iteration 2 is there, its own record says it.
    const later = roleMessages(record.plan, record.iterations.slice(0, 2), { pending });
    expect(later.filter((m) => m.title === "反復 2 の要件")).toHaveLength(1);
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
      expect(u.costUsd).toBeCloseTo(((u.inputTokens ?? 0) + (u.outputTokens ?? 0)) / 1_000_000, 12);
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

  it("takes an ended run's versions from its record, not from files an earlier run left", async () => {
    const record = await plannedRun();
    const short = { ...record, iterations: record.iterations.slice(0, 1) };
    const ended: RunDetail = { summary: summary("a"), record: short, progress: null, files: [] };
    expect(versionsOf(ended, record.iterations)).toBe(short.iterations);
  });

  it("leaves out the iteration files of an earlier run in the same folder", async () => {
    const record = await plannedRun();
    const progress = { scores: [6] } as unknown as RunDetail["progress"];
    const running: RunDetail = {
      summary: summary("a", { running: true }),
      record: null,
      progress,
      files: [],
    };
    expect(versionsOf(running, record.iterations).map((it) => it.index)).toEqual([1]);
  });

  it("shows the totals of each role for a record that kept no calls", async () => {
    const record = await plannedRun();
    const { calls: _calls, models: _models, ...old } = record;
    const detail: RunDetail = { summary: summary("old"), record: old, progress: null, files: [] };
    const rows = usageOf(detail);
    expect(rows.map((u) => u.role)).toEqual(["planner", "painter", "critic"]);
    for (const u of rows) {
      expect(u).toMatchObject({ model: null, calls: null, costUsd: null });
      expect(u.inputTokens).toBe(record.usage[u.role].inputTokens);
    }
    expect(usageOf({ ...detail, record })).toEqual(usageByRole(record.calls ?? [], record.models));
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

describe("the comparison of two runs", () => {
  const models = { painter: "large", critic: "small" };

  it("gives what differs and what is the same, and leaves out what neither says", () => {
    const { different, same } = compareRuns(
      summary("a", { finalScore: 7, iterations: 2, models, spentUsd: 0.5 }),
      summary("b", { finalScore: 8, iterations: 2, models: { ...models, planner: "large" } }),
    );
    expect(different).toEqual([
      { name: "点数", values: ["7", "8"] },
      { name: "Planner", values: ["なし", "large"] },
      // Only one says it, so the other is not taken for free.
      { name: "費用の目安", values: ["$0.5000", "記録なし"] },
    ]);
    expect(same).toEqual([
      { name: "反復", value: "2" },
      { name: "Painter", value: "large" },
      { name: "Critic", value: "small" },
    ]);
  });
});

describe("the start screen", () => {
  const summary = (over: Partial<RunSummary>): RunSummary => ({
    name: "r",
    brief: "b",
    state: "done",
    running: false,
    iterations: 2,
    finalScore: 8,
    models: { planner: "p", painter: "p", critic: "c" },
    spentUsd: 0.2,
    budgetUsd: null,
    image: null,
    imageSize: null,
    parent: null,
    updatedAt: "",
    ...over,
  });
  it("estimates from ended runs with the same models, per iteration", () => {
    const runs = [
      summary({}),
      summary({ iterations: 4, spentUsd: 0.2 }),
      summary({ running: true, spentUsd: 9 }),
      summary({ spentUsd: null }),
      summary({ models: { painter: "p", critic: "c" }, spentUsd: 9 }),
    ];
    const e = estimateSpend(runs, { planner: "p", painter: "p", critic: "c" }, 3);
    expect(e?.runs).toBe(2);
    expect(e?.usd).toBeCloseTo(((0.1 + 0.05) / 2) * 3);
    expect(estimateSpend(runs, { painter: "x", critic: "c" }, 3)).toBeUndefined();
  });

  it("needs a budget unless every role is a workflow", () => {
    const workflow = (id: string) => id.endsWith("-workflow");
    expect(needsBudget(workflow, { painter: "a-workflow", critic: "b-workflow" })).toBe(false);
    expect(
      needsBudget(workflow, { planner: "a", painter: "a-workflow", critic: "b-workflow" }),
    ).toBe(true);
  });
});

describe("the models to choose from", () => {
  const profile = (id: string, more = {}) => ({
    id,
    model: id,
    vision: true,
    workflow: false,
    pricing: { inputPerMTok: 4, outputPerMTok: 20 },
    ...more,
  });

  it("tells the price and the limits of one apart from its name", () => {
    expect(profileNote(profile("large"))).toBe("入力 $4・出力 $20（100万トークンあたり）");
    expect(profileNote(profile("cc", { pricing: null, vision: false }))).toBe(
      "Claude Code の workflow・画像を見られません",
    );
  });

  it("says once what is missing for those that cannot be chosen", () => {
    const profiles = [
      profile("a", { missing: "KEY_1" }),
      profile("b"),
      profile("c", { missing: "KEY_2" }),
      profile("d", { missing: "KEY_1" }),
    ];
    expect(missingLines(profiles)).toEqual(["KEY_1 が未設定: a、d", "KEY_2 が未設定: c"]);
    expect(missingLines([profile("b")])).toEqual([]);
  });
});
