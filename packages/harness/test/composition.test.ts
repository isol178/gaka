import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Progress,
  parseCritique,
  progressWriter,
  renderRecap,
  runSession,
  ScriptedAdapter,
  type SessionConfig,
  type SessionEvent,
} from "../src/index.ts";
import { pngSize } from "../src/model/types.ts";
import {
  CRITIC_COMPOSITION_SYSTEM,
  CRITIC_SYSTEM,
  PLANNER_COMPOSITION_SYSTEM,
  PLANNER_SYSTEM,
} from "../src/prompts.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function run(name: string, extra: Partial<SessionConfig> = {}, criticId = "scripted") {
  const c = cassette(name);
  const adapter = (turns: typeof c.critic, id = "scripted") =>
    new ScriptedAdapter(profile(id), turns);
  const planner = c.planner === undefined ? undefined : adapter(c.planner);
  const painter = adapter(c.painter);
  const critic = adapter(c.critic, criticId);
  const events: SessionEvent[] = [];
  const record = await runSession({
    brief: "A quiet mountain lake at dawn",
    canvas: CANVAS,
    ...(planner === undefined ? {} : { planner, requirements: true }),
    painter,
    critic,
    composition: true,
    maxIterations: 3,
    maxRetries: 1,
    observation: "B",
    imageTokenBudget: 10_000,
    onEvent: (e) => events.push(e),
    ...extra,
  });
  return { record, planner, painter, critic, events };
}

const reply = (extra: object) => JSON.stringify({ score: 5, done: false, fixes: [], ...extra });
const fix = { layer: "sky", instruction: "Darken it" };

describe("reading a critique with composition", () => {
  it("takes the optional notes, and null for the ones left out", () => {
    const where = { x: 0.7, y: 0, w: 0.3, h: 0.2 };
    const full = { path: [{ what: "the cloud", x: 0.8, y: 0.1 }], rest: "the lake", problems: [] };
    const r = parseCritique(
      reply({ composition: full, fixes: [{ ...fix, aspect: "focus", where, problem: "Bright" }] }),
    );
    expect(r).toMatchObject({ ok: true, critique: { composition: full, fixes: [{ where }] } });
    const bare = parseCritique(reply({ composition: null, focus: null, fixes: [fix] }));
    expect(bare).toEqual({ ok: true, critique: { score: 5, done: false, fixes: [fix] } });
  });

  it("offers the critique without the faulty notes, and only without those", () => {
    const faulty = parseCritique(
      reply({
        composition: { path: [] },
        fixes: [{ ...fix, aspect: "mood", problem: "Bright" }, fix],
      }),
    );
    expect(faulty).toMatchObject({ ok: false });
    expect(!faulty.ok && faulty.usable).toEqual({
      score: 5,
      done: false,
      fixes: [{ ...fix, problem: "Bright" }, fix],
    });
    const broken = parseCritique(reply({ score: 12, composition: { path: [] } }));
    expect(!broken.ok && broken.usable).toBeFalsy();
  });
});

describe("composition in a session", () => {
  it("goes from the Critic to the Planner and the Painter, with the place and the problem", async () => {
    const { record, planner, painter, critic, events } = await run("composition-finding");
    expect(critic.requests[0]?.system).toBe(CRITIC_COMPOSITION_SYSTEM);
    const asked = planner?.requests[1]?.prompt ?? "";
    expect(asked).toContain(
      "- critic-2 (the Critic, layer water, focus): Calm the surface: no strokes, a soft dark reflection. (problem: Hard bright strokes are the first thing seen; area: x 0.55-0.95, y 0.65-0.95)",
    );
    expect(asked).toContain(
      "as the Critic estimates: the bright strokes on the water -> the near ridge -> the pale horizon; it rests at: nowhere",
    );
    expect(asked).toContain("Composition problems it saw: The strokes on the water");
    const paint = painter.requests[1]?.prompt ?? "";
    expect(paint).toContain("(problem: Hard bright strokes are the first thing seen; area: x 0.55");
    // The finding that was put off is not passed on.
    expect(paint).not.toContain("The gradient shows bands");

    const md = renderRecap(record);
    expect(md).toContain("## 視線の順（推定）");
    expect(md).toContain("- 反復 1: 1. the bright strokes on the water → 2. the near ridge");
    expect(md).toContain(
      "指摘 critic-2: ［焦点］Hard bright strokes are the first thing seen（案: Calm the surface",
    );

    const dir = mkdtempSync(join(tmpdir(), "gaka-composition-"));
    dirs.push(dir);
    const write = progressWriter(dir);
    const read = () => JSON.parse(readFileSync(join(dir, "progress.json"), "utf8")) as Progress;
    const seen = events.flatMap((e) => {
      write(e);
      return e.type === "iteration" ? [read().composition?.iteration] : [];
    });
    // The second critique had none, so the first one's must not stay up for it.
    expect(seen).toEqual([1, undefined]);
  });

  it("gives the Critic's fixes their place and problem without a Planner too", async () => {
    const { painter } = await run("composition-finding", { requirements: false });
    expect(painter.requests[1]?.prompt).toContain(
      "2. [water] Calm the surface: no strokes, a soft dark reflection. (problem: Hard bright",
    );
  });

  it("is left out when it is off, or when the Critic does not see the whole picture", async () => {
    const off = await run("composition-finding", { composition: false });
    const blind = await run("composition-finding", { observation: "numeric" }, "scripted-blind");
    const noRoom = await run("composition-finding", { imageTokenBudget: 1 });
    for (const { critic, record } of [off, blind, noRoom]) {
      expect(critic.requests[0]?.system).toBe(CRITIC_SYSTEM);
      expect(record.iterations[0]?.critique).not.toHaveProperty("composition");
    }
  });

  it("is not planned for either when the Critic sees no images", async () => {
    const reviews = [{ verdict: "revise", note: "Lower" }, { verdict: "approve" }] as const;
    const c = cassette("plan-with-focus");
    const systems = async (extra: Partial<SessionConfig>, criticId?: string) => {
      const [plan] = c.planner ?? [];
      if (plan === undefined) throw new Error("no plan");
      const planner = new ScriptedAdapter(profile("scripted"), [plan, ...(c.planner ?? [])]);
      const answers = [...reviews];
      const reviewPlan = async () => answers.shift() ?? { verdict: "reject" as const };
      await run("plan-with-focus", { planner, reviewPlan, ...extra }, criticId);
      return planner.requests.slice(0, 2).map((r) => r.system);
    };
    const plain = [PLANNER_SYSTEM, PLANNER_SYSTEM];
    expect(await systems({}, "scripted-blind")).toEqual(plain);
    expect(await systems({ observation: "numeric" })).toEqual(plain);
    expect(await systems({})).toEqual([PLANNER_COMPOSITION_SYSTEM, PLANNER_COMPOSITION_SYSTEM]);
  });

  it("tells the Critic about faulty notes and missing answers at once", async () => {
    const c = cassette("composition-finding");
    const second = JSON.parse(c.critic[1]?.text ?? "");
    const { checks: _, ...faulty } = { ...second, composition: { path: [] } };
    const critic = new ScriptedAdapter(profile("scripted"), [
      ...c.critic.slice(0, 1),
      { text: JSON.stringify(faulty) },
      ...c.critic.slice(1),
    ]);
    await run("composition-finding", { critic });
    const again = critic.requests[2]?.prompt ?? "";
    expect(again).toContain("/composition/path: must NOT have fewer than 1 items");
    expect(again).toContain("/checks: answer 'r1' exactly once");
  });

  it("looks closer next time at the place of the first fix that names one", async () => {
    const { record } = await run("composition-finding", { observation: "C" });
    expect(record.iterations[1]?.imagesShown).toContain("focus");
  });

  it("looks closer at the fix the Planner adopted, not at one it put off", async () => {
    const c = cassette("composition-finding");
    const first = JSON.parse(c.critic[0]?.text ?? "");
    // The first fix is put off; its place is wide and low, the adopted one's is 0.4 by 0.3.
    first.fixes[0].where = { x: 0, y: 0, w: 0.9, h: 0.1 };
    const critic = new ScriptedAdapter(profile("scripted"), [
      { text: JSON.stringify(first) },
      ...c.critic.slice(1),
    ]);
    await run("composition-finding", { observation: "C", critic });
    const png = critic.requests[1]?.images?.find((im) => im.label === "focus")?.png;
    expect(png && pngSize(png)).toEqual({
      width: Math.round(CANVAS.width * 0.4),
      height: Math.round(CANVAS.height * 0.3),
    });
  });

  it("keeps a critique that answered the requirements over a later one that did not", async () => {
    const { record } = await run("composition-slip-then-no-checks");
    expect(record.status).toBe("done");
    expect(record.iterations[1]).toMatchObject({
      criticAttempts: 2,
      critique: { done: true, checks: [{ id: "r1", result: "met" }] },
    });
  });

  it("goes on with the critique in hand when asking again fails, but not without one", async () => {
    const { record } = await run("composition-retry-fails");
    expect(record.status).toBe("done");
    expect(record.iterations[1]).toMatchObject({ criticAttempts: 2, critique: { done: true } });
    expect(record.iterations[1]?.rejected.at(-1)).toEqual(["the call failed: 503 overloaded"]);

    const critic = new ScriptedAdapter(profile("scripted"), [
      { text: "", error: "503 overloaded" },
    ]);
    await expect(run("composition-finding", { critic })).rejects.toThrow("503 overloaded");
  });

  it("asks again about faulty notes, then goes on without them", async () => {
    const { record, critic } = await run("composition-faulty");
    expect(critic.requests[1]?.prompt).toContain("/composition/path/0/x: must be <= 1");
    expect(record.iterations[0]).toMatchObject({ criticAttempts: 2, critique: { score: 5 } });
    expect(record.iterations[0]?.critique.fixes[1]?.aspect).toBe("focus");
    expect(record.status).toBe("done");
  });

  it("holds the Critic's reading against the focus and order the plan names", async () => {
    const { record, planner, painter, critic } = await run("plan-with-focus");
    expect(planner?.requests[0]?.system).toBe(PLANNER_COMPOSITION_SYSTEM);
    expect(painter.requests[0]?.prompt).toContain('"focus":{"what":"the near ridge"');
    const judged = critic.requests[0]?.prompt ?? "";
    expect(judged).toContain("Planned focus: the near ridge, at x 0.35, y 0.55");
    expect(judged).toContain("Planned order for the eye: the near ridge -> its reflection");
    expect(renderRecap(record)).toContain("- 狙う焦点: the near ridge（左から 35%、上から 55%）");

    const plain = await run("composition-finding");
    expect(plain.critic.requests[0]?.prompt).not.toContain("Planned focus");
    const off = await run("plan-with-focus", { composition: false });
    expect(off.planner?.requests[0]?.system).toBe(PLANNER_SYSTEM);
    expect(PLANNER_SYSTEM).not.toContain("gaze");
    expect(off.critic.requests[0]?.prompt).not.toContain("Planned focus");
    expect(off.record.iterations[0]?.imagesShown).toEqual(["thumbnail"]);
  });

  it("shows the picture in three tones, only when every other image fits", async () => {
    const roomy = await run("composition-put-off-place", { observation: "C" });
    expect(roomy.record.iterations[1]?.imagesShown).toEqual(["thumbnail", "changed", "tones"]);
    expect(roomy.critic.requests[1]?.prompt).toContain('"tones" is the whole picture');
    expect(roomy.critic.requests[1]?.prompt).toContain("may show only one or two of them");
    // Room for the thumbnail and the tones, but not for the changed region: the tones go too.
    const tight = await run("composition-put-off-place", {
      observation: "C",
      imageTokenBudget: 86,
    });
    expect(tight.record.iterations[0]?.imagesShown).toEqual(["thumbnail", "tones"]);
    expect(tight.record.iterations[1]).toMatchObject({
      imagesShown: ["thumbnail"],
      imagesDropped: ["changed", "tones"],
    });
    expect(tight.critic.requests[1]?.prompt).not.toContain('"tones" is');
  });
});
