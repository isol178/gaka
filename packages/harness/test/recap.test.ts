import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  changedLayers,
  REPO_ROOT,
  renderRecap,
  reorderedLayers,
  runSession,
  ScriptedAdapter,
  type SessionConfig,
  type SessionRecord,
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

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function plannedRun(outDir?: string): Promise<SessionRecord> {
  const c = cassette("landscape-planned");
  return runSession({
    ...BASE,
    planner: new ScriptedAdapter(profile("scripted"), c.planner ?? []),
    painter: new ScriptedAdapter(profile("scripted"), c.painter),
    critic: new ScriptedAdapter(profile("scripted"), c.critic),
    ...(outDir ? { outDir } : {}),
  });
}

describe("renderRecap", () => {
  it("names removed layers and the size limits", async () => {
    const record = await plannedRun();
    const [first, second] = record.iterations;
    if (first === undefined || second === undefined) throw new Error("expected two iterations");
    const layers = first.painting.layers.slice(0, 2) as unknown as typeof first.painting.layers;
    const md = renderRecap({
      ...record,
      iterations: [first, { ...second, painting: { ...first.painting, layers } }],
      limits: { maxLayers: 5, maxOps: 90, spentUsd: 0 },
    });
    expect(md).toContain("| なし（消した: water） |");
    expect(md).toContain("- レイヤー数の上限: 5");
    expect(md).toContain("- 命令数の上限: 90");
  });

  it("summarises the result, the plan, each iteration and the spend", async () => {
    const record = await plannedRun();
    const md = renderRecap(record, {
      models: { planner: "scripted", painter: "scripted", critic: "scripted" },
      costUsd: 0.0123,
    });

    expect(md).toContain("お題: A quiet mountain lake at dawn");
    expect(md).toContain("- 状態: 完成（Critic が完成と判断）");
    expect(md).toContain("- 最終スコア: 8");
    expect(md).toContain("- 反復: 2 回");
    expect(md).toContain("- 点数の推移: 6 → 8");
    expect(md).toContain("Planner scripted / Painter scripted / Critic scripted");
    expect(md).toContain("## 計画");
    expect(md).toContain("- `mountains`:");
    expect(md).toContain("- 計画の再試行: 1 回");
    // First iteration paints every layer; the second replaces only the one the Critic named.
    expect(md).toMatch(
      /\| 1 \| 6 \| sky, mountains, water \| 1 \| thumbnail \| mountains: The near ridge/,
    );
    expect(md).toMatch(/\| 2 \| 8 \| mountains \| 0 \| thumbnail \| 完成 \|/);
    expect(md).toContain('<img src="iter-01.png" width="240" alt="反復 1（6 点）">');
    expect(md).toContain('<img src="iter-02.png"');
    expect(md).toMatch(/\| Planner \| \d+ \| \d+ \| 0 \|/);
    expect(md).toContain("費用: $0.0123");
  });

  it("is deterministic and gives the same text from a saved session.json", async () => {
    const record = await plannedRun();
    const saved = JSON.parse(JSON.stringify(record)) as SessionRecord;
    expect(renderRecap(saved)).toBe(renderRecap(record));
    expect(renderRecap(record)).toBe(renderRecap(record));
  });

  it("leaves out the plan and the Planner row when no planner ran", async () => {
    const c = cassette("landscape-planned");
    const record = await runSession({
      ...BASE,
      painter: new ScriptedAdapter(profile("scripted"), c.painter.slice(1)),
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
    });
    const md = renderRecap(record);
    expect(md).not.toContain("## 計画");
    expect(md).not.toContain("| Planner |");
    expect(md).toContain("- モデル: Painter scripted / Critic scripted");
  });

  it("says why it stopped and skips empty sections when nothing was painted", () => {
    const zero = { inputTokens: 0, outputTokens: 0, imageTokens: 0 };
    const record: SessionRecord = {
      brief: "x",
      observation: "A",
      status: "invalid_output",
      plannerAttempts: 3,
      iterations: [],
      usage: { planner: zero, painter: zero, critic: zero },
    };
    const md = renderRecap(record, { error: "bad | output\nagain C:\\tmp\\" });
    expect(md).toContain("- 状態: 規定を満たす出力が得られず終了");
    // A trailing backslash must not swallow the escape of a pipe or the end of the cell.
    expect(md).toContain("- エラー: bad \\| output again C:\\\\tmp\\\\");
    expect(md).toContain("- 最終スコア: —");
    expect(md).not.toContain("## 反復ごと");
    expect(md).not.toContain("<img");
  });
});

describe("reorderedLayers", () => {
  const p = (...ids: string[]) => ({ layers: ids.map((id) => ({ id, ops: [] })) }) as never;

  it("sees layers that changed places, not ones that came or went", () => {
    expect(reorderedLayers(p("a", "b"), p("b", "a"))).toBe(true);
    expect(reorderedLayers(p("a", "b", "c"), p("a", "x", "c"))).toBe(false);
    expect(reorderedLayers(undefined, p("a"))).toBe(false);
  });
});

describe("changedLayers", () => {
  it("lists every layer first, then only the layers whose ops changed", () => {
    const a = {
      version: "0.1" as const,
      canvas: { width: 8, height: 8, seed: 1, background: "#000000" },
      layers: [
        { id: "sky", ops: [] },
        { id: "water", ops: [] },
      ],
    };
    const b = structuredClone(a);
    b.layers[1] = { id: "water", ops: [{ op: "fill", color: "#112233" }] } as never;
    expect(changedLayers(undefined, a as never)).toEqual(["sky", "water"]);
    expect(changedLayers(a as never, b as never)).toEqual(["water"]);
  });
});

describe("gaka recap", () => {
  it("rebuilds recap.md from a run folder", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "gaka-recap-"));
    dirs.push(outDir);
    const record = await plannedRun(outDir);
    expect(existsSync(join(outDir, "iter-01.png"))).toBe(true);
    writeFileSync(join(outDir, "session.json"), JSON.stringify(record));

    const printed = execFileSync(
      join(REPO_ROOT, "node_modules/.bin/tsx"),
      [join(REPO_ROOT, "packages/harness/src/cli.ts"), "recap", outDir],
      { encoding: "utf8" },
    );
    expect(printed.trim()).toBe(join(outDir, "recap.md"));
    expect(readFileSync(join(outDir, "recap.md"), "utf8")).toBe(renderRecap(record));
  });
});
