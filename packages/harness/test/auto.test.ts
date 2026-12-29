import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type CapabilityProfile,
  formatProgressLine,
  isLargeChange,
  type LargeChange,
  REPO_ROOT,
  renderRecap,
  runSession,
  ScriptedAdapter,
  type ScriptedTurn,
  type SessionConfig,
  type SessionEvent,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const BASE: Omit<SessionConfig, "painter" | "critic" | "planner"> = {
  brief: "A quiet mountain lake at dawn",
  canvas: CANVAS,
  maxIterations: 4,
  maxRetries: 2,
  observation: "B",
  imageTokenBudget: 10_000,
};

/** A priced copy of the scripted profile: 1 USD per million tokens either way. */
const PRICED: CapabilityProfile = {
  ...profile("scripted"),
  pricing: { inputPerMTok: 1, outputPerMTok: 1 },
};

/** The planned cassette, with the first critique asking for fixes across two layers. */
function cassetteWithLargeChange(): ReturnType<typeof cassette> {
  const c = cassette("landscape-planned");
  const first = JSON.parse(c.critic[0]?.text ?? "{}");
  first.fixes = [...first.fixes, { layer: "water", instruction: "Mirror the ridge in the water." }];
  const critic: ScriptedTurn[] = [
    { ...c.critic[0], text: JSON.stringify(first) },
    ...c.critic.slice(1),
  ];
  return { ...c, critic };
}

function config(
  c: ReturnType<typeof cassette>,
  extra: Partial<SessionConfig> = {},
  p: CapabilityProfile = profile("scripted"),
): SessionConfig {
  return {
    ...BASE,
    planner: new ScriptedAdapter(p, c.planner ?? []),
    painter: new ScriptedAdapter(p, c.painter),
    critic: new ScriptedAdapter(p, c.critic),
    ...extra,
  };
}

describe("isLargeChange", () => {
  const painting = {
    version: "0.1" as const,
    canvas: CANVAS,
    layers: [
      { id: "sky", ops: [] },
      { id: "water", ops: [] },
    ],
  } as unknown as Parameters<typeof isLargeChange>[0];

  it("lets a fix to one existing layer through", () => {
    expect(isLargeChange(painting, [{ layer: "sky", instruction: "warmer" }])).toEqual([]);
    expect(
      isLargeChange(painting, [
        { layer: "sky", instruction: "warmer" },
        { layer: "sky", instruction: "softer" },
      ]),
    ).toEqual([]);
  });

  it("flags fixes across layers and fixes that add a layer", () => {
    expect(
      isLargeChange(painting, [
        { layer: "sky", instruction: "a" },
        { layer: "water", instruction: "b" },
      ]),
    ).toEqual(["2 枚のレイヤーにまたがる修正（sky, water）"]);
    expect(isLargeChange(painting, [{ layer: "boat", instruction: "add a boat" }])).toEqual([
      "新しいレイヤーを足す修正（boat）",
    ]);
  });
});

describe("limits", () => {
  it("stops once the Critic's score reaches the target", async () => {
    const record = await runSession(
      config(cassette("landscape-planned"), { limits: { targetScore: 6 } }),
    );
    expect(record.status).toBe("target_score");
    expect(record.iterations).toHaveLength(1);
    expect(record.finalScore).toBe(6);
    expect(record.limits).toEqual({ targetScore: 6, spentUsd: 0 });
  });

  it("stops before an iteration that would go past the budget", async () => {
    const unlimited = await runSession(config(cassette("landscape-planned"), {}, PRICED));
    expect(unlimited.status).toBe("done");
    expect(unlimited.iterations).toHaveLength(2);

    // Measure the spend up to the end of iteration 1, then allow a little less than one more.
    const one = await runSession(
      config(cassette("landscape-planned"), { limits: { targetScore: 6 } }, PRICED),
    );
    const afterFirst = one.limits?.spentUsd ?? 0;
    expect(afterFirst).toBeGreaterThan(0);
    const record = await runSession(
      config(cassette("landscape-planned"), { limits: { budgetUsd: afterFirst * 1.2 } }, PRICED),
    );
    expect(record.status).toBe("budget");
    expect(record.iterations).toHaveLength(1);
    expect(record.limits?.spentUsd).toBeCloseTo(afterFirst, 6);
    expect(record.limits?.spentUsd).toBeLessThanOrEqual(afterFirst * 1.2);
  });

  it("does not retry when another reply like the last one would go past the budget", async () => {
    const cut: ScriptedTurn = {
      text: "",
      usage: { inputTokens: 0, outputTokens: 600_000 },
      stopReason: "max_tokens",
    };
    const go = async (budgetUsd: number) => {
      const painter = new ScriptedAdapter(PRICED, [cut, cut, cut]);
      const record = await runSession({
        ...BASE,
        painter,
        critic: new ScriptedAdapter(PRICED, []),
        limits: { budgetUsd },
      });
      return [record.status, painter.requests.length, record.limits?.spentUsd];
    };
    // Each reply costs 0.60 USD.
    expect(await go(1)).toEqual(["budget", 1, 0.6]);
    expect(await go(1.3)).toEqual(["budget", 2, 1.2]);
    expect(await go(5)).toEqual(["invalid_output", 3, 1.8]);
  });

  it("tells both models the size limit that is in force", async () => {
    const c = cassette("landscape-multi-layer");
    const painter = new ScriptedAdapter(profile("scripted"), c.painter);
    const critic = new ScriptedAdapter(profile("scripted"), c.critic);
    const first = await runSession({ ...BASE, painter, critic, limits: { maxLayers: 3 } });
    expect(critic.requests[0]?.prompt).toContain("at most 3 layers");

    // A branch from a painting over the limit may keep its size, so that is what it is told.
    const start = first.iterations[0];
    if (start === undefined) throw new Error("no iteration");
    const branch = new ScriptedAdapter(profile("scripted"), c.painter.slice(2));
    await runSession({
      ...BASE,
      painter: branch,
      critic: new ScriptedAdapter(profile("scripted"), c.critic.slice(1)),
      limits: { maxLayers: 2 },
      from: { painting: start.painting, critique: start.critique },
    });
    expect(branch.requests[0]?.prompt).toContain("at most 3 layers");
  });

  it("leaves the record as it was when no limits are given", async () => {
    const record = await runSession(config(cassette("landscape-planned")));
    expect(record).not.toHaveProperty("limits");
    expect(record).not.toHaveProperty("decisions");
  });
});

describe("large composition changes", () => {
  it("go ahead on their own when nobody is asked, and are recorded", async () => {
    const events: SessionEvent[] = [];
    const record = await runSession(
      config(cassetteWithLargeChange(), { onEvent: (e) => events.push(e) }),
    );
    expect(record.status).toBe("done");
    expect(record.decisions).toEqual([
      expect.objectContaining({
        iteration: 2,
        approved: true,
        by: "auto",
        reasons: ["2 枚のレイヤーにまたがる修正（mountains, water）"],
      }),
    ]);
    const decision = events.find((e) => e.type === "decision");
    expect(decision && formatProgressLine(decision, 4)).toBe(
      "反復 2 の前: 2 枚のレイヤーにまたがる修正（mountains, water） → 自動で続行",
    );
  });

  it("stop when the person says no", async () => {
    const asked: LargeChange[] = [];
    const record = await runSession(
      config(cassetteWithLargeChange(), {
        approve: async (change) => {
          asked.push(change);
          return false;
        },
      }),
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]?.fixes.map((f) => f.layer)).toEqual(["mountains", "water"]);
    expect(record.status).toBe("declined");
    expect(record.iterations).toHaveLength(1);
    expect(record.decisions?.[0]).toMatchObject({ approved: false, by: "person" });
  });

  it("stop at the break when a stop comes while the person decides", async () => {
    const stop = new AbortController();
    const record = await runSession(
      config(cassetteWithLargeChange(), {
        signal: stop.signal,
        approve: async () => {
          stop.abort();
          return false;
        },
      }),
    );
    // Neither declined nor carried on: the stop came first.
    expect(record.status).toBe("stopped");
    expect(record.iterations).toHaveLength(1);
    expect(record.decisions).toBeUndefined();
  });

  it("carry on when the person says yes, and show in the recap", async () => {
    const record = await runSession(
      config(cassetteWithLargeChange(), {
        approve: async () => true,
        limits: { budgetUsd: 1, targetScore: 9 },
      }),
    );
    expect(record.status).toBe("done");
    const md = renderRecap(record);
    expect(md).toContain("- 予算: $1 のうち $0.0000 を使用");
    expect(md).toContain("- 目標点: 9");
    expect(md).toContain("## 構図の大きな変更");
    expect(md).toContain(
      "- 反復 2 の前: 続行（人が判断）。2 枚のレイヤーにまたがる修正（mountains, water）。",
    );
  });

  it("is never asked about after the last iteration", async () => {
    const asked: LargeChange[] = [];
    await runSession(
      config(cassetteWithLargeChange(), {
        maxIterations: 1,
        approve: async (change) => {
          asked.push(change);
          return true;
        },
      }),
    );
    expect(asked).toEqual([]);
  });
});

describe("gaka paint --auto", () => {
  it("refuses to run unattended without a budget", () => {
    const r = spawnSync(
      join(REPO_ROOT, "node_modules/.bin/tsx"),
      [
        join(REPO_ROOT, "packages/harness/src/cli.ts"),
        "paint",
        "--brief",
        "x",
        "--painter",
        "scripted",
        "--critic",
        "scripted",
        "--auto",
      ],
      { encoding: "utf8" },
    );
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--budget-usd");
  });
});
