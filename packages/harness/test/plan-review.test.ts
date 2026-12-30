import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatPlan,
  type Plan,
  type PlanReviewRound,
  type PlanVerdict,
  parsePlanAnswer,
  planQuestion,
  REPO_ROOT,
  renderRecap,
  runSession,
  ScriptedAdapter,
  type SessionEvent,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("reading a person's answer to a plan", () => {
  it("takes y and n, treats other text as a revision, and asks again on an empty answer", () => {
    expect(parsePlanAnswer(" y ")).toEqual({ verdict: "approve" });
    expect(parsePlanAnswer("承認")).toEqual({ verdict: "approve" });
    expect(parsePlanAnswer("N")).toEqual({ verdict: "reject" });
    expect(parsePlanAnswer("空をもっと暗く")).toEqual({
      verdict: "revise",
      note: "空をもっと暗く",
    });
    expect(parsePlanAnswer("   ")).toBeUndefined();
  });

  it("shows the whole plan and offers a revision only while some are left", () => {
    const plan: Plan = {
      composition: "Low horizon",
      palette: ["#112233", "#ddeeff"],
      layers: [
        { id: "sky", intent: "gradient" },
        { id: "water", intent: "reflection" },
      ],
      doneWhen: ["The horizon is low"],
    };
    expect(formatPlan(plan, { round: 1, revisionsLeft: 1 })).not.toContain("狙う");
    const aimed = { ...plan, focus: { what: "湖", x: 0.5, y: 0.7 }, gaze: ["湖", "山"] };
    const shown = formatPlan(aimed, { round: 1, revisionsLeft: 1 });
    expect(shown).toContain("狙う焦点: 湖（左から 50%、上から 70%）\n狙う視線の順: 湖 → 山");
    const text = formatPlan(plan, { round: 2, revisionsLeft: 1 });
    expect(text).toContain("修正した計画です（第2版）");
    expect(text).toContain("パレット: #112233 #ddeeff");
    expect(text).toContain("  2. water: reflection");
    expect(text).toContain("  - The horizon is low");
    expect(planQuestion({ round: 1, revisionsLeft: 3 })).toContain("あと 3 回");
    expect(planQuestion({ round: 4, revisionsLeft: 0 })).toContain("これ以上は作り直せません");
  });
});

describe("approving the plan in a session", () => {
  const run = (name: string, answers: PlanVerdict[], maxPlanRevisions?: number) => {
    const c = cassette(name);
    const planner = new ScriptedAdapter(profile("scripted"), c.planner ?? []);
    const painter = new ScriptedAdapter(profile("scripted"), c.painter);
    const critic = new ScriptedAdapter(profile("scripted"), c.critic);
    const rounds: PlanReviewRound[] = [];
    const shown: Plan[] = [];
    const events: SessionEvent[] = [];
    const done = runSession({
      brief: "A quiet mountain lake at dawn",
      canvas: CANVAS,
      planner,
      painter,
      critic,
      maxIterations: 4,
      maxRetries: 2,
      observation: "B",
      imageTokenBudget: 10_000,
      onEvent: (e) => events.push(e),
      reviewPlan: async (plan, round) => {
        shown.push(plan);
        rounds.push(round);
        const a = answers[rounds.length - 1];
        if (a === undefined) throw new Error("no more answers");
        return a;
      },
      ...(maxPlanRevisions !== undefined ? { maxPlanRevisions } : {}),
    });
    return { done, planner, painter, rounds, shown, events };
  };

  it("paints nothing when the person turns the plan down", async () => {
    const r = run("landscape-planned", [{ verdict: "reject" }]);
    const record = await r.done;
    expect(record.status).toBe("plan_rejected");
    expect(record.iterations).toEqual([]);
    expect(r.painter.requests).toEqual([]);
    expect(record.planReviews).toEqual([{ round: 1, verdict: "reject" }]);
    const recap = renderRecap(record);
    expect(recap).toContain("計画を却下して終了");
    expect(recap).toContain("- 1 版目: 却下");
  });

  it("sends a revision back to the Planner and paints with the approved plan", async () => {
    const r = run("landscape-plan-revised", [
      { verdict: "revise", note: "  Make the sky darker at the top. " },
      { verdict: "approve" },
    ]);
    const record = await r.done;
    expect(record.status).toBe("done");
    expect(r.rounds).toEqual([
      { round: 1, revisionsLeft: 3 },
      { round: 2, revisionsLeft: 2 },
    ]);
    // The Planner's third call carries the plan it made and the person's note, trimmed.
    const revise = r.planner.requests[2]?.prompt ?? "";
    expect(revise).toContain(JSON.stringify(r.shown[0]));
    expect(revise).toContain("asks for this change:\nMake the sky darker at the top.\n");
    expect(record.plan).toEqual(r.shown[1]);
    expect(record.plan?.composition).toContain("darker dawn sky");
    expect(r.painter.requests[0]?.prompt).toContain("darker dawn sky");
    expect(record.planReviews).toEqual([
      { round: 1, verdict: "revise", note: "Make the sky darker at the top." },
      { round: 2, verdict: "approve" },
    ]);
    expect(r.events.filter((e) => e.type === "planned")).toHaveLength(2);
    const recap = renderRecap(record);
    expect(recap).toContain("- 1 版目: 修正を依頼: Make the sky darker at the top.");
    expect(recap).toContain("- 2 版目: 承認");
  });

  it("stops before painting when a stop comes while the plan is being read", async () => {
    const c = cassette("landscape-planned");
    const painter = new ScriptedAdapter(profile("scripted"), c.painter);
    const stop = new AbortController();
    const record = await runSession({
      brief: "A quiet mountain lake at dawn",
      canvas: CANVAS,
      planner: new ScriptedAdapter(profile("scripted"), c.planner ?? []),
      painter,
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      maxIterations: 4,
      maxRetries: 2,
      observation: "B",
      imageTokenBudget: 10_000,
      signal: stop.signal,
      reviewPlan: async () => {
        stop.abort();
        return { verdict: "approve" };
      },
    });
    expect(record.status).toBe("stopped");
    expect(record.iterations).toEqual([]);
    expect(painter.requests).toEqual([]);
    // The answer given after the stop is not kept as the person's decision.
    expect(record.planReviews).toBeUndefined();
  });

  it("ends without painting when a revision is asked for past the limit", async () => {
    const r = run("landscape-plan-revised", [{ verdict: "revise", note: "darker" }], 0);
    const record = await r.done;
    expect(r.rounds).toEqual([{ round: 1, revisionsLeft: 0 }]);
    expect(record.status).toBe("plan_rejected");
    expect(r.planner.requests).toHaveLength(2);
    expect(renderRecap(record)).toContain("作り直しの上限に達した");
  });

  it("does not show anything when there is no planner", async () => {
    const c = cassette("landscape-planned");
    let asked = false;
    const record = await runSession({
      brief: "A quiet mountain lake at dawn",
      canvas: CANVAS,
      painter: new ScriptedAdapter(profile("scripted"), c.painter.slice(1)),
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      maxIterations: 1,
      maxRetries: 2,
      observation: "B",
      imageTokenBudget: 10_000,
      reviewPlan: async () => {
        asked = true;
        return { verdict: "reject" };
      },
    });
    expect(asked).toBe(false);
    expect(record).not.toHaveProperty("planReviews");
  });
});

describe("gaka paint --approve-plan", () => {
  const cli = (...args: string[]) => {
    const out = mkdtempSync(join(tmpdir(), "gaka-plan-"));
    dirs.push(out);
    return spawnSync(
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
        "--out",
        join(out, "run"),
        "--approve-plan",
        ...args,
      ],
      { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
    );
  };

  it("needs a planner, and a terminal to answer on", () => {
    const noPlanner = cli("--no-planner");
    expect(noPlanner.status).toBe(2);
    expect(noPlanner.stderr).toContain("needs a Planner");
    // The Painter's model plans when no other is named.
    const noTerminal = cli();
    expect(noTerminal.status).toBe(2);
    expect(noTerminal.stderr).toContain("needs a terminal");
  });
});
