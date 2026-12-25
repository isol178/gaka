import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parsePlan, runSession, ScriptedAdapter } from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const PLAN = {
  composition: "Low horizon, ridges across the middle.",
  palette: ["#f2d8b8", "#3b4a60"],
  layers: [
    { id: "sky", intent: "gradient" },
    { id: "mountains", intent: "two ridges" },
  ],
  doneWhen: ["The near ridge is darker than the far ridge"],
};

describe("parsePlan", () => {
  it("accepts a plan wrapped in a code fence", () => {
    const r = parsePlan(`\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``);
    expect(r.ok).toBe(true);
  });

  it("names the missing field", () => {
    const { doneWhen: _, ...rest } = PLAN;
    const r = parsePlan(JSON.stringify(rest));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/doneWhen/);
  });

  it("rejects duplicate layer ids", () => {
    const r = parsePlan(JSON.stringify({ ...PLAN, layers: [PLAN.layers[0], PLAN.layers[0]] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/duplicate layer id 'sky'/);
  });

  it("takes a focus and an order for the eye, and offers the plan without a faulty one", () => {
    const focus = { what: "the lake", x: 0.5, y: 0.7 };
    const gaze = ["the lake", "the ridge"];
    expect(parsePlan(JSON.stringify({ ...PLAN, focus, gaze }))).toMatchObject({ ok: true });
    expect(parsePlan(JSON.stringify({ ...PLAN, focus: null, gaze: null }))).toEqual({
      ok: true,
      plan: PLAN,
    });
    const faulty = parsePlan(JSON.stringify({ ...PLAN, focus: { ...focus, x: 50 }, gaze }));
    expect(faulty).toMatchObject({ ok: false, errors: ["/focus/x: must be <= 1"] });
    expect(!faulty.ok && faulty.usable).toEqual({ ...PLAN, gaze });
    const broken = parsePlan(JSON.stringify({ ...PLAN, palette: [], focus: "the lake" }));
    expect(broken).not.toHaveProperty("usable");
    // The schema does not see a repeated id: it must be told in the same reply.
    const twice = { ...PLAN, layers: [PLAN.layers[0], PLAN.layers[0]], focus: { ...focus, x: 50 } };
    expect(parsePlan(JSON.stringify(twice))).toEqual({
      ok: false,
      errors: ["/focus/x: must be <= 1", "/layers: duplicate layer id 'sky'"],
    });
  });

  it("takes any number of layers and rejects bad colors", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `l${i}`, intent: "x" }));
    expect(parsePlan(JSON.stringify({ ...PLAN, layers: many })).ok).toBe(true);
    expect(parsePlan(JSON.stringify({ ...PLAN, palette: ["red", "#000000"] })).ok).toBe(false);
  });
});

async function runPlanned(maxRetries = 2, outDir?: string) {
  const c = cassette("landscape-planned");
  const planner = new ScriptedAdapter(profile("scripted"), c.planner ?? []);
  const painter = new ScriptedAdapter(profile("scripted"), c.painter);
  const critic = new ScriptedAdapter(profile("scripted"), c.critic);
  const record = await runSession({
    brief: "A quiet mountain lake at dawn",
    canvas: CANVAS,
    planner,
    painter,
    critic,
    maxIterations: 4,
    maxRetries,
    observation: "B",
    imageTokenBudget: 10_000,
    ...(outDir ? { outDir } : {}),
  });
  return { record, planner, painter, critic };
}

describe("runSession with a planner", () => {
  it("retries an invalid plan, then holds the painter to the planned layers", async () => {
    const { record, planner, painter, critic } = await runPlanned();
    expect(record.status).toBe("done");
    expect(record.plannerAttempts).toBe(2);
    expect(record.plan?.layers.map((l) => l.id)).toEqual(["sky", "mountains", "water"]);
    expect(planner.requests[1]?.prompt).toContain("doneWhen");
    // The first painting used unplanned layer ids and was sent back with the planned ones.
    expect(record.iterations[0]?.painterAttempts).toBe(2);
    expect(record.iterations[0]?.rejected[0]?.[0]).toMatch(/as planned/);
    expect(record.finalPainting?.layers.map((l) => l.id)).toEqual(["sky", "mountains", "water"]);
    expect(planner.remaining + painter.remaining + critic.remaining).toBe(0);
  });

  it("passes the plan to the painter and the completion criteria to the critic", async () => {
    const { painter, critic } = await runPlanned();
    expect(painter.requests[0]?.prompt).toContain("Plan from the Planner");
    expect(painter.requests.at(-1)?.prompt).toContain("Plan from the Planner");
    expect(critic.requests[0]?.prompt).toContain("The water reflects the sky colors");
  });

  it("counts planner usage separately", async () => {
    const { record } = await runPlanned();
    expect(record.usage.planner.inputTokens).toBeGreaterThan(0);
    expect(record.usage.planner.imageTokens).toBe(0);
  });

  it("stops before painting when the planner never produces a valid plan", async () => {
    const { record, painter } = await runPlanned(0);
    expect(record.status).toBe("invalid_output");
    expect(record.plan).toBeUndefined();
    expect(record.iterations).toHaveLength(0);
    expect(painter.requests).toHaveLength(0);
  });

  it("writes plan.json next to the iterations", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "gaka-plan-"));
    try {
      await runPlanned(2, outDir);
      const saved = JSON.parse(readFileSync(join(outDir, "plan.json"), "utf8"));
      expect(saved.layers).toHaveLength(3);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("lets a revision add to the planned layers but not remove one", async () => {
    const c = cassette("landscape-planned");
    const painter = new ScriptedAdapter(profile("scripted"), [
      c.painter[1] ?? { text: "" },
      { text: JSON.stringify({ remove: ["sky"], layers: [{ id: "clouds", ops: [] }] }) },
      { text: JSON.stringify({ layers: [{ id: "clouds", ops: [] }] }) },
    ]);
    const record = await runSession({
      brief: "x",
      canvas: CANVAS,
      planner: new ScriptedAdapter(profile("scripted"), [c.planner?.[1] ?? { text: "" }]),
      painter,
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      maxIterations: 4,
      maxRetries: 1,
      observation: "B",
      imageTokenBudget: 0,
    });
    expect(record.status).toBe("done");
    expect(record.iterations[1]?.rejected[0]?.[0]).toMatch(/'sky' is a planned layer/);
    expect(record.finalPainting?.layers.map((l) => l.id)).toEqual([
      "sky",
      "mountains",
      "water",
      "clouds",
    ]);
  });
});

describe("runSession without a planner", () => {
  it("keeps the painter's original first prompt", async () => {
    const c = cassette("landscape-retry");
    const painter = new ScriptedAdapter(profile("scripted"), c.painter);
    const record = await runSession({
      brief: "x",
      canvas: CANVAS,
      painter,
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      maxIterations: 4,
      maxRetries: 2,
      observation: "B",
      imageTokenBudget: 0,
    });
    expect(record.plannerAttempts).toBe(0);
    expect(record.usage.planner.inputTokens).toBe(0);
    expect(painter.requests[0]?.prompt).toContain("as many as the painting needs");
    expect(painter.requests[0]?.prompt).not.toContain("Planner");
  });
});
