import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatProgressLine,
  lineage,
  loadStart,
  REPO_ROOT,
  renderRecap,
  runSession,
  ScriptedAdapter,
  type SessionConfig,
  type SessionRecord,
  type StartFrom,
} from "../src/index.ts";
import { painterRevisePrompt } from "../src/prompts.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const BRIEF = "A quiet mountain lake at dawn";
const c = cassette("landscape-planned");

/** The full planned run: iteration 1 (score 6, fix mountains), then iteration 2 (done). */
async function original(outDir?: string): Promise<SessionRecord> {
  return runSession({
    brief: BRIEF,
    canvas: CANVAS,
    planner: new ScriptedAdapter(profile("scripted"), c.planner ?? []),
    painter: new ScriptedAdapter(profile("scripted"), c.painter),
    critic: new ScriptedAdapter(profile("scripted"), c.critic),
    maxIterations: 4,
    maxRetries: 2,
    observation: "B",
    imageTokenBudget: 10_000,
    ...(outDir !== undefined ? { outDir } : {}),
  });
}

/** A branch from iteration 1 that replays the original's second Painter and Critic turns. */
function branchConfig(from: StartFrom, extra: Partial<SessionConfig> = {}) {
  const painter = new ScriptedAdapter(profile("scripted"), c.painter.slice(2));
  const cfg: SessionConfig = {
    brief: BRIEF,
    canvas: from.painting.canvas,
    painter,
    critic: new ScriptedAdapter(profile("scripted"), c.critic.slice(1)),
    maxIterations: 3,
    maxRetries: 2,
    observation: "B",
    imageTokenBudget: 10_000,
    from,
    ...extra,
  };
  return { cfg, painter };
}

describe("painterRevisePrompt", () => {
  const painting = { version: "0.1", canvas: CANVAS, layers: [{ id: "sky", ops: [] }] } as never;

  it("asks for the Critic's fixes as before when there is no note", () => {
    const text = painterRevisePrompt(BRIEF, painting, [{ layer: "sky", instruction: "warmer" }]);
    expect(text).toContain("Critic's requested fixes:\n1. [sky] warmer");
    expect(text).toContain("rewrite all the layers they name (sky)");
  });

  it("lets a revision add regions but not change existing ones", () => {
    const text = painterRevisePrompt(BRIEF, painting, [{ layer: "sky", instruction: "softer" }]);
    expect(text).toContain("Existing regions cannot change.");
    expect(text).toContain("under a new name");
  });

  it("names each layer the fixes touch once", () => {
    const text = painterRevisePrompt(BRIEF, painting, [
      { layer: "water", instruction: "calmer" },
      { layer: "sky", instruction: "softer" },
      { layer: "water", instruction: "darker" },
    ]);
    expect(text).toContain("rewrite all the layers they name (water, sky)");
  });

  it("puts the person's note in place of the fixes", () => {
    const text = painterRevisePrompt(BRIEF, painting, [], undefined, ["Make it dusk"]);
    expect(text).toContain("The person asks for this change (they come first):\n1. Make it dusk");
    expect(text).not.toContain("Critic's requested fixes");
  });
});

describe("runSession from an earlier iteration", () => {
  it("revises from that version with the person's note, keeps the plan and records the parent", async () => {
    const first = await original();
    const it1 = first.iterations[0];
    if (it1 === undefined) throw new Error("no iteration 1");
    const { cfg, painter } = branchConfig({
      painting: it1.painting,
      critique: it1.critique,
      note: "Lower the ridge",
      ...(first.plan ? { plan: first.plan } : {}),
      parent: { run: "runs/a", iteration: 1 },
    });
    const starts: (string | undefined)[] = [];
    const record = await runSession({
      ...cfg,
      onEvent: (e) => {
        if (e.type === "start") starts.push(formatProgressLine(e, 3));
      },
    });
    expect(record.status).toBe("done");
    expect(record.iterations).toHaveLength(1);
    expect(record.plannerAttempts).toBe(0);
    expect(record.plan).toEqual(first.plan);
    expect(record.parent).toEqual({ run: "runs/a", iteration: 1, note: "Lower the ridge" });
    expect(painter.requests[0]?.prompt).toContain("Lower the ridge");
    expect(painter.requests[0]?.prompt).not.toContain("Critic's requested fixes");
    expect(starts).toEqual(["runs/a の反復 1 から描き直します（指示: Lower the ridge）"]);
  });

  it("gives the same picture from the same version", async () => {
    const first = await original();
    const [it1, it2] = first.iterations;
    if (it1 === undefined || it2 === undefined) throw new Error("expected two iterations");
    const from: StartFrom = { painting: it1.painting, critique: it1.critique };
    const a = await runSession(branchConfig(from).cfg);
    const b = await runSession(branchConfig(from).cfg);
    expect(a.iterations[0]?.pixelHash).toBe(b.iterations[0]?.pixelHash);
    // Following the Critic's own fixes with the same Painter reply rebuilds the original's iteration 2.
    expect(a.iterations[0]?.pixelHash).toBe(it2.pixelHash);
    expect(a).not.toHaveProperty("parent");
  });

  it("needs a critique or a note to know what to change first", async () => {
    const first = await original();
    const it1 = first.iterations[0];
    if (it1 === undefined) throw new Error("no iteration 1");
    await expect(runSession(branchConfig({ painting: it1.painting }).cfg)).rejects.toThrow(
      /critique or a note/,
    );
  });
});

describe("loadStart and lineage", () => {
  it("reads a run's last iteration, its plan and brief, and traces runs back", async () => {
    const base = mkdtempSync(join(tmpdir(), "gaka-branch-"));
    const runA = join(base, "runs", "a");
    await original(runA);

    const fromDir = loadStart(runA, { base });
    expect(fromDir.brief).toBe(BRIEF);
    expect(fromDir.from.parent).toEqual({ run: join("runs", "a"), iteration: 2 });
    expect(fromDir.from.plan?.layers.map((l) => l.id)).toEqual(["sky", "mountains", "water"]);

    const fromFile = loadStart(join(runA, "iter-01.json"), { base, note: "Lower the ridge" });
    expect(fromFile.from.parent).toEqual({ run: join("runs", "a"), iteration: 1 });
    expect(fromFile.from.note).toBe("Lower the ridge");
    expect(fromFile.from.critique?.score).toBe(6);

    const runB = join(base, "runs", "b");
    const b = await runSession({ ...branchConfig(fromFile.from).cfg, outDir: runB });
    const runC = join(base, "runs", "c");
    const c2 = await runSession({
      ...branchConfig(loadStart(join(runB, "iter-01.json"), { base }).from).cfg,
      outDir: runC,
    });
    expect(lineage(b, base)).toEqual([
      { run: join("runs", "a"), iteration: 1, note: "Lower the ridge", score: 6 },
    ]);
    const line = lineage(c2, base);
    expect(line.map((s) => s.run)).toEqual([join("runs", "b"), join("runs", "a")]);
    expect(line[0]?.score).toBe(8);

    const md = renderRecap(c2, { lineage: line });
    expect(md).toContain("## 系統");
    expect(md).toContain(`- 出発点: \`${join("runs", "b")}\` の反復 1（8 点）`);
    expect(md).toContain(
      `- 2 つ前: \`${join("runs", "a")}\` の反復 1（6 点）。指示: Lower the ridge`,
    );
  });

  it("stops at a run that points back at itself", () => {
    const base = mkdtempSync(join(tmpdir(), "gaka-loop-"));
    mkdirSync(join(base, "x"));
    const parent = { run: "x", iteration: 1 };
    writeFileSync(join(base, "x", "session.json"), JSON.stringify({ parent }));
    expect(lineage({ parent } as SessionRecord, base)).toEqual([parent]);
  });

  it("explains a file that is missing or holds no valid painting", () => {
    const base = mkdtempSync(join(tmpdir(), "gaka-bad-"));
    expect(() => loadStart(join(base, "iter-01.json"), { base })).toThrow(/does not exist/);
    writeFileSync(join(base, "iter-01.json"), JSON.stringify({ painting: { version: "0.1" } }));
    expect(() => loadStart(join(base, "iter-01.json"), { base })).toThrow(/valid painting/);
    expect(() => loadStart(mkdtempSync(join(tmpdir(), "gaka-empty-")), { base })).toThrow(
      /no iter-NN\.json/,
    );
  });
});

describe("gaka paint --from", () => {
  const cli = (...args: string[]) =>
    spawnSync(
      join(REPO_ROOT, "node_modules/.bin/tsx"),
      [join(REPO_ROOT, "packages/harness/src/cli.ts"), "paint", ...args],
      { encoding: "utf8" },
    );

  it("refuses a note without a starting point", () => {
    const r = cli("--brief", "x", "--painter", "scripted", "--critic", "scripted", "--note", "y");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("needs --from");
  });

  it("refuses a Planner on a branch, since the earlier plan still holds", () => {
    const r = cli(
      "--from",
      "x",
      "--planner",
      "scripted",
      "--painter",
      "scripted",
      "--critic",
      "scripted",
    );
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--planner");
  });
});
