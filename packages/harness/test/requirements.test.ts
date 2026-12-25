import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkErrors,
  type Definition,
  type Finding,
  formatProgressLine,
  type LargeChange,
  loadStart,
  numberOf,
  type OpenRequirement,
  type PersonNote,
  type Progress,
  parseDefinition,
  plannerViews,
  progressWriter,
  type Requirement,
  renderRecap,
  runSession,
  ScriptedAdapter,
  type ScriptedTurn,
  type SessionConfig,
  type SessionEvent,
  type SessionRecord,
  unsettled,
  withPlainChecks,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const critic = (n: number): Finding => ({
  id: `critic-${n}`,
  by: "critic",
  text: "x",
  layer: "sky",
});
const person: Finding = { id: "person-1", by: "person", text: "darker" };
const req = (extra: Record<string, unknown> = {}) => ({
  need: "n1",
  priority: "must",
  statement: "The lake is still",
  check: "No strokes on it",
  layers: ["water"],
  ...extra,
});
const reply = (extra: Record<string, unknown> = {}) => ({
  needs: [{ id: "n1", need: "quiet", from: ["critic-1"] }],
  requirements: [req()],
  keep: [],
  triage: [{ finding: "critic-1", decision: "adopt" }],
  ...extra,
});
function parse(
  value: unknown,
  findings: Finding[] = [critic(1)],
  opts: { previous?: Finding[]; open?: OpenRequirement[] } = {},
) {
  const open = opts.open ?? [];
  return parseDefinition({
    current: { findings, open },
    ...(opts.previous ? { previous: { findings: opts.previous, open } } : {}),
    lastNumber: open.length,
  })(JSON.stringify(value));
}
const errorsOf = (r: ReturnType<typeof parse>) => (r.ok ? "" : r.errors.join("\n"));
const known = (misses: number, by: "critic" | "person" = "critic"): OpenRequirement[] => [
  {
    requirement: {
      ...req(),
      id: "r1",
      ...(by === "person" ? { person: true } : {}),
    } as Requirement,
    misses,
  },
];

describe("the Planner's requirements", () => {
  it("get their numbers from the harness, and null keys count as left out", () => {
    const r = parse(reply({ requirements: [req({ id: null }), req({ statement: "b" })] }));
    expect(r.ok && r.value.requirements.map((x) => x.id)).toEqual(["r1", "r2"]);
    expect(r.ok && r.value.base).toBe("current");
  });

  it("are read back from any kind of id", () => {
    expect(["r12", "critic-3", "person-10", "odd"].map(numberOf)).toEqual([12, 3, 10, 0]);
  });

  it("must deal with every finding once, with a reason to put one off", () => {
    expect(errorsOf(parse(reply(), [critic(1), critic(2)]))).toContain(
      "no decision for 'critic-2'",
    );
    const put = (extra: object) =>
      parse(
        reply({
          triage: [
            { finding: "critic-1", decision: "adopt" },
            { finding: "critic-2", decision: "defer", ...extra },
          ],
        }),
        [critic(1), critic(2)],
      );
    expect(errorsOf(put({}))).toContain("give a reason");
    expect(put({ reason: "later" }).ok).toBe(true);
    const twice = reply({ triage: [reply().triage[0], reply().triage[0]] });
    expect(errorsOf(parse(twice))).toContain("appears twice");
    const unknown = reply({
      triage: [...reply().triage, { finding: "critic-9", decision: "adopt" }],
    });
    expect(errorsOf(parse(unknown))).toContain("no finding 'critic-9'");
  });

  it("must link adopted findings, needs and requirements", () => {
    const loose = reply({ needs: [{ id: "n1", need: "quiet", from: [] }] });
    expect(errorsOf(parse(loose))).toContain("no need comes from it");
    const idle = reply({
      needs: [...reply().needs, { id: "n2", need: "warm", from: ["critic-1"] }],
    });
    expect(errorsOf(parse(idle))).toContain("no requirement serves 'n2'");
    expect(errorsOf(parse(reply({ requirements: [req({ need: "n7" })] })))).toContain(
      "no need 'n7'",
    );
    // Without findings the Planner may still ask for something from the brief.
    expect(parse(reply({ needs: [{ id: "n1", need: "q", from: [] }], triage: [] }), []).ok).toBe(
      true,
    );
  });

  it("are at most three, not counting a person's", () => {
    const n = (count: number, need = "n1") =>
      Array.from({ length: count }, (_, i) => req({ need, statement: `${need} ${i}` }));
    expect(errorsOf(parse(reply({ requirements: n(4) })))).toContain("at most 3");
    const both = reply({
      needs: [...reply().needs, { id: "n2", need: "dark", from: ["person-1"] }],
      requirements: [...n(3), ...n(2, "n2")],
      triage: [...reply().triage, { finding: "person-1", decision: "adopt" }],
    });
    const r = parse(both, [critic(1), person]);
    expect(r.ok && r.value.requirements.map((x) => x.person ?? false)).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it("always take up what a person asked for, as a must", () => {
    const asked = (decision: string, priority = "must") =>
      parse(
        {
          ...reply({ requirements: [req({ priority })] }),
          needs: [{ id: "n1", need: "dark", from: decision === "adopt" ? ["person-1"] : [] }],
          triage: [{ finding: "person-1", decision, reason: "no" }],
        },
        [person],
      );
    expect(errorsOf(asked("defer"))).toContain("must be adopted");
    expect(errorsOf(asked("reject"))).toContain("must be adopted");
    expect(errorsOf(asked("adopt", "should"))).toContain('so it is a "must"');
    expect(asked("adopt").ok).toBe(true);
  });

  it("let a person's new request replace an open one, and nothing else", () => {
    const open: Finding = { id: "r1", by: "person", text: "The lake is still" };
    const value = {
      ...reply({ requirements: [req({ statement: "The lake is stormy" })] }),
      needs: [{ id: "n1", need: "storm", from: ["person-1"] }],
      triage: [
        { finding: "person-1", decision: "adopt" },
        { finding: "r1", decision: "reject", reason: "They now want a storm" },
      ],
    };
    const opts = { open: known(1, "person") };
    expect(parse(value, [open, person], opts).ok).toBe(true);
    // Without a newer request there is nothing to replace it with.
    const alone = {
      ...value,
      needs: [{ id: "n1", need: "storm", from: [] }],
      triage: value.triage.slice(1),
    };
    expect(errorsOf(parse(alone, [open], opts))).toContain("must be adopted");
    // Of two requests waiting, only the older one may give way.
    const two = (drop: string, keep: string) =>
      parse(
        reply({
          needs: [{ id: "n1", need: "storm", from: [keep] }],
          triage: [
            { finding: keep, decision: "adopt" },
            { finding: drop, decision: "reject", reason: "They changed their mind" },
          ],
        }),
        [person, { ...person, id: "person-2" }],
      );
    expect(two("person-1", "person-2").ok).toBe(true);
    expect(errorsOf(two("person-2", "person-1"))).toContain("must be adopted");
  });

  it("cannot be repeated unchanged after two misses in a row", () => {
    const open: Finding = { id: "r1", by: "critic", text: "The lake is still" };
    const again = (extra: object, misses: number, id: string | undefined = "r1") =>
      parse(
        {
          ...reply({ requirements: [req({ ...(id ? { id } : {}), ...extra })] }),
          needs: [{ id: "n1", need: "quiet", from: ["r1"] }],
          triage: [{ finding: "r1", decision: "adopt" }],
        },
        [open],
        { open: known(misses) },
      );
    expect(again({}, 1).ok).toBe(true);
    expect(errorsOf(again({}, 2))).toContain("missed 2 times in a row");
    // Leaving the id out does not get around it: the same words are the same requirement.
    expect(errorsOf(again({ id: null }, 2, undefined))).toContain("'r1' was missed 2 times");
    expect(again({ check: "At most one ripple" }, 2).ok).toBe(true);
    expect(errorsOf(again({ id: "r5" }, 1))).toContain("no open requirement 'r5'");
  });

  it("name at least one layer, so a large change is noticed", () => {
    expect(errorsOf(parse(reply({ requirements: [req({ layers: [] })] })))).toContain("/layers");
  });

  it("name the version when there is a choice, and only then", () => {
    const both = { previous: [critic(2)] };
    expect(errorsOf(parse(reply(), [critic(1)], both))).toContain("pick");
    expect(errorsOf(parse(reply({ base: "previous" })))).toContain('only "current"');
    // Going back means deciding on that version's findings.
    expect(errorsOf(parse(reply({ base: "previous" }), [critic(1)], both))).toContain("'critic-2'");
  });
});

describe("checking requirements", () => {
  const rs = [
    { ...req(), id: "r1" },
    { ...req({ priority: "should" }), id: "r2" },
  ] as Requirement[];
  const c = (id: string, result: "met" | "partly" | "unmet") => ({ id, result, evidence: "e" });
  it("needs one answer each, and no done while a must is open", () => {
    expect(checkErrors(rs, { done: false }).join()).toContain("answer 'r1'");
    expect(
      checkErrors(rs, { done: false, checks: [c("r1", "met"), c("r2", "met"), c("r9", "met")] }),
    ).toEqual(["/checks: there is no requirement 'r9'"]);
    const open = [c("r1", "partly"), c("r2", "met")];
    expect(checkErrors(rs, { done: false, checks: open })).toEqual([]);
    expect(checkErrors(rs, { done: true, checks: open }).join()).toContain("not met: r1");
    expect(checkErrors(rs, { done: true, checks: [c("r1", "met"), c("r2", "unmet")] })).toEqual([]);
  });

  it("counts misses in a row until it is met or reworded", () => {
    const [r] = rs as [Requirement];
    const after = (q: Requirement, result: "met" | "partly" | "unmet", open: OpenRequirement[]) =>
      unsettled({ findings: [], requirements: [q], triage: [] }, [c("r1", result)], open).open;
    const twice = after(r, "partly", after(r, "unmet", []));
    expect(twice).toMatchObject([{ misses: 2, last: { result: "partly" } }]);
    expect(after({ ...r, check: "new" }, "unmet", twice)[0]?.misses).toBe(1);
    expect(after(r, "met", twice)).toEqual([]);
  });

  it("makes do with what the Critic did say, and never calls that done", () => {
    const said = { score: 8, done: true, fixes: [], checks: [c("r1", "met"), c("r9", "met")] };
    const plain = withPlainChecks(rs, said);
    expect(plain).toMatchObject({ score: 8, done: false });
    expect(plain.checks?.map((x) => [x.id, x.result])).toEqual([
      ["r1", "met"],
      ["r2", "unmet"],
    ]);
  });
});

async function run(
  name: string,
  extra: Partial<SessionConfig> = {},
  change: { planner?: ScriptedTurn[] } = {},
) {
  const c = cassette(name);
  const planner = new ScriptedAdapter(profile("scripted"), change.planner ?? c.planner ?? []);
  const painter = new ScriptedAdapter(profile("scripted"), c.painter);
  const criticModel = new ScriptedAdapter(profile("scripted"), c.critic);
  const events: SessionEvent[] = [];
  const record = await runSession({
    brief: "A quiet mountain lake at dawn",
    canvas: CANVAS,
    planner,
    painter,
    critic: criticModel,
    requirements: true,
    maxIterations: 5,
    maxRetries: 2,
    observation: "B",
    imageTokenBudget: 10_000,
    onEvent: (e) => events.push(e),
    ...extra,
  });
  return { record, planner, painter, critic: criticModel, events };
}
const definition = (r: SessionRecord, i: number) => r.iterations[i]?.definition as Definition;

describe("requirements in a session", () => {
  it("go from the findings through the Planner to the Painter and the Critic", async () => {
    const { record, planner, painter, critic, events } = await run("requirements-merged");
    const asked = planner.requests[1]?.prompt ?? "";
    expect(asked).toContain("- critic-1 (the Critic, layer sky): Soften the hard strokes");
    expect(asked).toContain("Round 2 of 5");
    expect(planner.requests[1]?.images?.map((im) => im.label)).toEqual(["current"]);

    const paint = painter.requests[1]?.prompt ?? "";
    expect(paint).toContain("Need: The scene should feel quiet at first sight\n- r1 (must)");
    expect(paint).toContain("Keep these as good as they are now:\n- The two ridges");
    expect(paint).toContain("not orders):\n- [sky] Soften");
    expect(paint).not.toContain("Critic's requested fixes");
    expect(critic.requests[0]?.prompt).not.toContain('"checks"');
    expect(critic.requests[1]?.prompt).toContain("- r2 (should): The sky fades smoothly");

    expect(record.iterations[1]?.critique.checks).toHaveLength(2);
    const md = renderRecap(record);
    expect(md).toContain("- 要求: The scene should feel quiet at first sight");
    expect(md).toContain("  - 指摘 critic-2: Calm the surface");
    expect(md).toContain(
      "  - 要件 r1（必須）: The lake reads as still water at a glance → 満たした（flat water）",
    );
    const lines = events.map((e) => formatProgressLine(e, 5) ?? "").join("\n");
    expect(lines).toContain("反復 2 の前: 要件 r1 The lake reads");

    const dir = mkdtempSync(join(tmpdir(), "gaka-requirements-"));
    dirs.push(dir);
    events.forEach(progressWriter(dir));
    const p = JSON.parse(readFileSync(join(dir, "progress.json"), "utf8")) as Progress;
    expect(p.requirements).toMatchObject({ iteration: 2, checks: [{ id: "r1" }, { id: "r2" }] });
  });

  it("carry a missed one to the Planner with the Critic's evidence", async () => {
    const { record, planner } = await run("requirements-unmet");
    // The Critic's "done" with an open must was sent back once.
    expect(record.iterations[1]?.criticAttempts).toBe(2);
    const asked = planner.requests[2]?.prompt ?? "";
    expect(asked).toContain("- r1 (open requirement): The lake reads as still water");
    expect(asked).toContain("last check: partly, flat but black; missed 1 time in a row");
    // Without a comparison both versions are offered, at the same scale.
    expect(planner.requests[2]?.images?.map((im) => im.label)).toEqual(["current", "previous"]);
  });

  it("offer only the current version when the Critic found it better", async () => {
    const c = cassette("requirements-unmet");
    const vote = (better: string) => ({ text: JSON.stringify({ better, reason: "x" }) });
    const planner = [...(c.planner ?? [])];
    const second = JSON.parse(planner[2]?.text ?? "");
    delete second.base;
    planner[2] = { text: JSON.stringify(second) };
    const critic = new ScriptedAdapter(profile("scripted"), [
      ...c.critic.slice(0, 1),
      ...c.critic.slice(2, 3),
      vote("second"),
      vote("first"),
      ...c.critic.slice(3),
      vote("second"),
      vote("first"),
    ]);
    const r = await run("requirements-unmet", { compare: true, critic }, { planner });
    expect(r.record.status).toBe("done");
    expect(r.planner.requests[2]?.images?.map((im) => im.label)).toEqual(["current"]);
    expect(r.planner.requests[2]?.prompt).toContain('painted from "current"');
  });

  it("record the Planner's pick of an earlier version and its reason", async () => {
    const { record, events } = await run("requirements-planner-goes-back", { compare: true });
    expect(record.iterations[2]).toMatchObject({ base: 1, baseBy: "planner" });
    expect(definition(record, 2).baseReason).toBe("The dawn light was better there");
    expect(renderRecap(record)).toContain(
      "反復 1 から描き直した（Planner が選択: The dawn light was better there）",
    );
    const lines = events.map((e) => formatProgressLine(e, 5) ?? "").join("\n");
    expect(lines).toContain("反復 1 に戻して描き直します（Planner が選択）");
  });

  it("leave the version to the Planner when the person does", async () => {
    let offered: boolean | undefined;
    const { record } = await run("requirements-planner-goes-back", {
      compare: true,
      chooseVersion: async (q) => {
        offered = q.planner;
        return undefined;
      },
    });
    expect(offered).toBe(true);
    expect(record.iterations[2]?.baseBy).toBe("planner");
  });

  it("show a person the requirements of a large change", async () => {
    const changes: LargeChange[] = [];
    const { record } = await run("requirements-merged", {
      approve: async (change) => {
        changes.push(change);
        return false;
      },
    });
    expect(record.status).toBe("declined");
    expect(changes[0]?.requirements?.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(renderRecap(record)).toContain("要件: r1（必須）: The lake reads");
  });

  it("are set again when a note arrives while the Planner or a person is deciding", async () => {
    const c = cassette("requirements-person");
    // First answer: only the Critic's finding. The note arrives during the call.
    const first = JSON.parse(c.planner?.[2]?.text ?? "");
    first.needs = first.needs.slice(1);
    first.requirements = first.requirements.slice(1);
    first.triage = first.triage.slice(0, 1);
    const planner = [
      ...(c.planner ?? []).slice(0, 1),
      { text: JSON.stringify(first) },
      ...(c.planner ?? []).slice(2),
    ];
    let sent: PersonNote[] = [];
    let calls = 0;
    const { record, painter } = await run(
      "requirements-person",
      {
        maxRetries: 0,
        notes: () => sent.splice(0),
        onEvent: (e) => {
          if (e.type === "defining")
            sent = calls++ === 0 ? [{ text: "Make the sky darker.", at: "t" }] : [];
        },
      },
      { planner },
    );
    expect(record.status).toBe("done");
    expect(definition(record, 1).requirements.map((r) => r.person ?? false)).toEqual([true, false]);
    expect(painter.requests[1]?.prompt).toContain(
      "own words (it comes before everything else):\n1. Make the sky darker.",
    );
  });

  it("give way to the Critic's fixes when the Planner refuses", async () => {
    const c = cassette("requirements-merged");
    const planner = [
      ...(c.planner ?? []).slice(0, 1),
      { text: "", stopReason: "refusal" as const },
    ];
    const { record, painter } = await run("requirements-merged", {}, { planner });
    expect(record.status).toBe("done");
    expect(record.iterations[1]?.definition).toMatchObject({ failed: "refused", attempts: 1 });
    expect(record.iterations[1]?.critique).not.toHaveProperty("checks");
    expect(painter.requests[1]?.prompt).toContain("Critic's requested fixes");
    expect(renderRecap(record)).toContain("Planner が応答を拒否したので");
  });

  it("work on a branch, without a new plan", async () => {
    const c = cassette("requirements-merged");
    const { record, planner } = await run(
      "requirements-merged",
      {
        from: {
          painting: JSON.parse(c.painter[0]?.text ?? ""),
          critique: JSON.parse(c.critic[0]?.text ?? ""),
        },
        painter: new ScriptedAdapter(profile("scripted"), c.painter.slice(1)),
        critic: new ScriptedAdapter(profile("scripted"), c.critic.slice(1)),
      },
      { planner: c.planner?.slice(1) ?? [] },
    );
    expect(record).toMatchObject({ status: "done", plannerAttempts: 0 });
    expect(planner.requests).toHaveLength(1);
    expect(definition(record, 0).requirements.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(renderRecap(record)).toContain("| Planner |");
  });

  it("stop for the budget before another Planner call, counting what the Planner cost", async () => {
    const c = cassette("requirements-unmet");
    const planner = new ScriptedAdapter(profile("scripted-priced"), c.planner ?? []);
    const free = await run("requirements-unmet", { planner });
    const again = new ScriptedAdapter(profile("scripted-priced"), c.planner ?? []);
    // Room for the plan and one definition, not for a second round like it.
    const total =
      (free.record.usage.planner.inputTokens + free.record.usage.planner.outputTokens) / 1e6;
    const r = await run("requirements-unmet", {
      planner: again,
      limits: { budgetUsd: total * 0.75 },
    });
    expect(r.record).toMatchObject({ status: "budget" });
    expect(r.record.iterations).toHaveLength(2);
    expect(again.requests).toHaveLength(2);
  });

  it("stop before the Painter when the Planner used up what was left", async () => {
    const c = cassette("requirements-merged");
    const priced = (turns: ScriptedTurn[], tokens: number[]) =>
      new ScriptedAdapter(
        profile("scripted-priced"),
        turns.map((t, i) => ({ ...t, usage: { inputTokens: tokens[i] ?? 0, outputTokens: 0 } })),
      );
    const go = async (budgetUsd: number) => {
      const painter = priced(c.painter, [100_000, 100_000]);
      const { record } = await run("requirements-merged", {
        planner: priced(c.planner ?? [], [100_000, 50_000]),
        painter,
        limits: { budgetUsd },
      });
      return { status: record.status, painted: painter.requests.length };
    };
    // $0.20 spent, then $0.05 for the requirements: another $0.10 painting needs $0.35.
    expect(await go(0.3)).toEqual({ status: "budget", painted: 1 });
    expect(await go(0.36)).toEqual({ status: "done", painted: 2 });
  });

  it("give way to the Critic's fixes when the Planner's provider fails", async () => {
    const { record, painter } = await run("requirements-planner-error");
    expect(record.status).toBe("done");
    expect(record.iterations[1]?.definition).toMatchObject({
      failed: "error",
      error: "529 overloaded",
      attempts: 1,
    });
    expect(painter.requests[1]?.prompt).toContain("Critic's requested fixes");
    expect(renderRecap(record)).toContain("Planner を呼び出せなかった（529 overloaded）");
  });

  it("bring a person's request along when the Planner goes back past it", async () => {
    const notes: PersonNote[] = [{ text: "Make the sky darker.", at: "t" }];
    let ready = false;
    const { record, painter, critic } = await run("requirements-request-carried", {
      notes: () => (ready ? notes.splice(0) : []),
      onEvent: (e) => {
        if (e.type === "iteration") ready = true;
      },
    });
    expect(record.iterations[2]).toMatchObject({ base: 1, baseBy: "planner" });
    expect(painter.requests[2]?.prompt).toContain("1. Make the sky darker.");
    expect(critic.requests.at(-1)?.prompt).toContain("Make the sky darker.");
  });

  it("show an open requirement as it stood at the version gone back to", async () => {
    const { planner } = await run("requirements-version-state");
    const asked = planner.requests[3]?.prompt ?? "";
    const previous = asked.slice(asked.indexOf('if you pick "previous"'));
    expect(previous).toContain("last check: partly, flat but black; missed 1 time in a row");
    expect(previous).not.toContain("last check: met");
  });

  it("go on in a branch with what the earlier run left open", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gaka-requirements-"));
    dirs.push(dir);
    const notes: PersonNote[] = [{ text: "Make the sky darker.", at: "t" }];
    let ready = false;
    await run("requirements-changed-request", {
      outDir: dir,
      maxIterations: 2,
      notes: () => (ready ? notes.splice(0) : []),
      onEvent: (e) => {
        if (e.type === "iteration") ready = true;
      },
    });
    const { from } = loadStart(dir, { base: dir, note: "Keep the ridges" });
    expect(from.unsettled?.open.map((o) => o.requirement.id)).toEqual(["r1"]);
    const c = cassette("requirements-merged");
    const planner = new ScriptedAdapter(profile("scripted"), [{ text: "no" }]);
    await run("requirements-merged", {
      from,
      planner,
      maxRetries: 0,
      maxIterations: 1,
      painter: new ScriptedAdapter(profile("scripted"), c.painter.slice(1)),
      critic: new ScriptedAdapter(profile("scripted"), c.critic.slice(0, 1)),
    });
    const asked = planner.requests[0]?.prompt ?? "";
    expect(asked).toContain("- r1 (open requirement from the person)");
    expect(asked).toContain("last check: unmet, top is still light");
    expect(asked).toContain("- person-1 (");
  });

  it("need a planner", async () => {
    const c = cassette("requirements-merged");
    const cfg = {
      brief: "b",
      canvas: CANVAS,
      painter: new ScriptedAdapter(profile("scripted"), c.painter),
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      requirements: true,
      maxIterations: 1,
      maxRetries: 0,
      observation: "B" as const,
      imageTokenBudget: 1000,
    };
    await expect(runSession(cfg)).rejects.toThrow("needs a planner");
  });
});

describe("the Planner's view of the versions", () => {
  it("shows only the current one when two do not fit", async () => {
    const { record } = await run("requirements-merged", { maxIterations: 1 });
    const { renderPainting } = await import("@gaka/renderer/node");
    const painting = record.finalPainting;
    if (painting === undefined) throw new Error("no painting");
    const big = { ...painting, canvas: { ...painting.canvas, width: 1024, height: 768 } };
    const { png } = renderPainting(big);
    const pair = ["current", "previous"].map((label) => ({ label, png }));
    const labels = (budget: number) =>
      plannerViews(pair, profile("scripted"), budget).map((im) => im.label);
    expect(labels(4000)).toEqual(["current", "previous"]);
    expect(labels(1000)).toEqual(["current-reduced", "previous-reduced"]);
    expect(labels(100)).toEqual(["current-reduced"]);
    expect(plannerViews(pair, profile("scripted-blind"), 4000)).toEqual([]);
  });
});
