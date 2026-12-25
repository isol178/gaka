import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfiles, MODEL_PROFILES_DIR, REPO_ROOT, type SessionRecord } from "@gaka/harness";
import { describe, expect, it } from "vitest";
import {
  baselinePath,
  type CaseResult,
  defaultSuites,
  fileStem,
  liveCell,
  loadSuite,
  type PairKey,
  pairQuestions,
  pairsPage,
  revisionMetrics,
  runCase,
  type Suite,
  summarize,
  tallyAnswers,
  writeBaseline,
} from "../src/index.ts";

const LIGHTHOUSE = "evals/probes/lighthouse.json";

describe("critic-probe", () => {
  /** Runs one probe against a stand-in model server that always gives `reply`. */
  async function probe(
    reply: string,
    problem?: ("focus" | "values")[],
    { vision = true, imageTokenBudget = 4000 } = {},
  ) {
    const prompts: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => {
        body += d;
      });
      req.on("end", () => {
        prompts.push(body);
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            choices: [{ message: { content: reply }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const sessionDir = mkdtempSync(join(tmpdir(), "gaka-sessions-"));
    try {
      const profiles = loadProfiles(MODEL_PROFILES_DIR);
      const local = profiles.get("local-ollama");
      if (!local) throw new Error("missing local-ollama profile");
      profiles.set("mock", {
        ...local,
        id: "mock",
        vision,
        imageTokensPerMegapixel: 1000,
        baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      });
      const results = await runCase(
        {
          id: "p",
          kind: "critic-probe",
          painting: LIGHTHOUSE,
          brief: "a lighthouse",
          critics: ["mock"],
          maxRetries: 0,
          imageTokenBudget,
          ...(problem ? { problem } : {}),
        },
        { suite: "s", profiles, env: {}, spentUsd: 0, maxCostUsd: 1, sessionDir },
      );
      const file = join(sessionDir, "s/p/mock_1/session.json");
      const saved = existsSync(file)
        ? (JSON.parse(readFileSync(file, "utf8")) as SessionRecord)
        : undefined;
      return { result: results[0], prompts, saved };
    } finally {
      server.close();
      rmSync(sessionDir, { recursive: true, force: true });
    }
  }
  const critique = (aspect: string) =>
    JSON.stringify({
      composition: { path: [{ what: "sky", x: 0.5, y: 0.2 }] },
      score: 4,
      done: false,
      fixes: [{ layer: "sky", aspect, problem: "too | bright", instruction: "darken it" }],
    });

  it("asks once and counts a fix with one of the expected aspects as found", async () => {
    const { result, prompts, saved } = await probe(critique("focus"), ["focus", "values"]);
    expect(result).toMatchObject({
      pass: true,
      metrics: { found: true, compositionFixes: 1, readsComposition: true },
    });
    expect(result?.metrics.fixes).not.toContain("|");
    expect(prompts).toHaveLength(1);
    expect(saved?.iterations).toHaveLength(1);
  });

  it("does not count a fix about something else", async () => {
    const { result } = await probe(critique("color"), ["focus"]);
    expect(result).toMatchObject({ pass: true, metrics: { found: false, compositionFixes: 0 } });
  });

  it("reports no 'found' for a painting without a problem", async () => {
    const { result } = await probe(critique("balance"));
    expect(result?.metrics).not.toHaveProperty("found");
    expect(result?.metrics.compositionFixes).toBe(1);
  });

  it("reports an unusable reply as an error, not as a miss", async () => {
    const { result } = await probe("no json here", ["focus"]);
    expect(result?.pass).toBe(false);
    expect(result?.metrics).not.toHaveProperty("found");
  });

  it("skips a Critic that does not accept images", async () => {
    const { result, prompts } = await probe(critique("color"), ["focus"], { vision: false });
    expect(result?.skipped).toMatch(/does not accept images/);
    expect(prompts).toHaveLength(0);
  });

  it("reports an error, not a miss, when the painting was not shown", async () => {
    const { result } = await probe(critique("color"), ["focus"], { imageTokenBudget: 0 });
    expect(result?.pass).toBe(false);
    expect(result?.errors.join()).toMatch(/imageTokenBudget/);
    expect(result?.metrics).not.toHaveProperty("found");
  });
});

describe("revisionMetrics", () => {
  it("counts fixes for a layer named twice in a row, met requirements and steps back", () => {
    const it1 = { index: 1, critique: { fixes: [{ layer: "sky" }] } };
    const it2 = {
      index: 2,
      base: 1,
      baseBy: "planner",
      critique: {
        fixes: [{ layer: "sky" }, { layer: "sea" }],
        checks: [{ result: "met" }, { result: "partly" }],
      },
    };
    const it3 = { index: 3, base: 1, baseBy: "planner", critique: { fixes: [{ layer: "rock" }] } };
    const record = { iterations: [it1, it2, it3] } as unknown as SessionRecord;
    expect(revisionMetrics(record)).toEqual({
      repeatedFixes: 1,
      requirementsChecked: 2,
      requirementsMet: 1,
      plannerWentBack: 1,
      plannerFailed: 0,
    });
  });
});

describe("blind pairs", () => {
  const suite: Suite = {
    id: "effect",
    tier: "live",
    description: "",
    cases: [
      {
        id: "c",
        kind: "live-session",
        brief: "a <b>lighthouse</b>",
        pairs: [
          { painter: "p", critic: "q" },
          { painter: "p", critic: "q", composition: true },
        ],
        conditions: ["B"],
        repeats: 2,
      },
    ],
  };
  const cells = ["p/q/B", "p/q+composition/B"];
  const results = cells.flatMap((cell) =>
    [1, 2].map(
      (n): CaseResult => ({
        suite: "effect",
        caseId: "c",
        variant: `${cell}#${n}`,
        // One run failed, so its repeat has nothing to be compared with.
        pass: !(cell === "p/q/B" && n === 2),
        errors: [],
        metrics: {},
        durationMs: 1,
      }),
    ),
  );

  it("pairs finished runs of neighbouring variants and keeps the variants off the page", () => {
    const dir = mkdtempSync(join(tmpdir(), "gaka-pairs-"));
    try {
      const finalPainting = JSON.parse(readFileSync(join(REPO_ROOT, LIGHTHOUSE), "utf8"));
      for (const r of results) {
        const d = join(dir, "sessions/effect/c", fileStem(r.variant ?? ""));
        mkdirSync(d, { recursive: true });
        writeFileSync(join(d, "session.json"), JSON.stringify({ finalPainting }));
      }
      const questions = pairQuestions(suite, dir, results);
      expect(questions).toHaveLength(1);
      expect([questions[0]?.key.left, questions[0]?.key.right].sort()).toEqual([...cells].sort());
      expect(questions[0]?.key.before).toBe("p/q/B");
      expect(pairQuestions(suite, dir, results).map((q) => q.key)).toEqual(
        questions.map((q) => q.key),
      );
      const page = pairsPage(questions);
      expect(page).not.toContain("composition");
      expect(page).not.toContain("<b>lighthouse");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("compares neighbouring pairs of the suite under one condition, and skips a missing one", () => {
    const dir = mkdtempSync(join(tmpdir(), "gaka-pairs-"));
    try {
      const pairs = [
        { painter: "p", critic: "q" },
        { painter: "p", critic: "q", composition: true },
        { planner: "r", painter: "p", critic: "q", composition: true, requirements: true },
      ];
      const conditions = ["A", "B"] as const;
      const [c] = suite.cases;
      const wide = {
        ...suite,
        cases: [{ ...c, pairs, conditions: [...conditions], repeats: 1 }],
      } as Suite;
      const finalPainting = JSON.parse(readFileSync(join(REPO_ROOT, LIGHTHOUSE), "utf8"));
      const runs = pairs.flatMap((pair) =>
        conditions.map((condition): CaseResult => {
          const variant = `${liveCell(pair, condition)}#1`;
          const d = join(dir, "sessions/effect/c", fileStem(variant));
          mkdirSync(d, { recursive: true });
          writeFileSync(join(d, "session.json"), JSON.stringify({ finalPainting }));
          // Under B, the pair in the middle failed.
          const pass = variant !== "p/q+composition/B#1";
          const base = { suite: "effect", caseId: "c", errors: [], metrics: {}, durationMs: 1 };
          return { ...base, variant, pass };
        }),
      );
      const compared = pairQuestions(wide, dir, runs).map(({ key }) => [
        key.before,
        key.left === key.before ? key.right : key.left,
      ]);
      expect(compared.sort()).toEqual([
        ["p/q+composition/A", "r>p/q+composition+requirements/A"],
        ["p/q/A", "p/q+composition/A"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts wins by variant, whichever side it was on", () => {
    const [before = "", after = ""] = cells;
    const key = (id: string, left: string, right: string): PairKey => ({
      id,
      caseId: "c",
      brief: "",
      left,
      right,
      before,
    });
    const keys = [key("q1", before, after), key("q2", after, before), key("q3", after, before)];
    expect(tallyAnswers(keys, { q1: "right", q2: "left", q3: "same" })).toEqual([
      { before, after, beforeWins: 0, afterWins: 2, same: 1 },
    ]);
    expect(() => tallyAnswers(keys, { q9: "left" })).toThrow(/no question/);
    expect(() => tallyAnswers(keys, { q1: "both" })).toThrow(/not left, right or same/);
  });
});

describe("live suites", () => {
  it("leaves experiments out of a run that names no suite", () => {
    const live = defaultSuites().filter((s) => s.tier === "live");
    expect(live.map((s) => s.id).sort()).toEqual(["live-haiku", "live-mvp"]);
  });

  it("writes no baseline for a suite that did not run", () => {
    expect(writeBaseline("never-ran", summarize("r", ["live"], []))).toBe(false);
    expect(existsSync(baselinePath("never-ran"))).toBe(false);
  });

  it("rejects requirements without a planner", () => {
    const dir = mkdtempSync(join(tmpdir(), "gaka-suite-"));
    try {
      const file = join(dir, "s.json");
      const pair = { painter: "p", critic: "q", requirements: true };
      const c = { id: "c", kind: "live-session", brief: "b", pairs: [pair], conditions: ["B"] };
      writeFileSync(file, JSON.stringify({ id: "s", tier: "live", description: "", cases: [c] }));
      expect(() => loadSuite(file)).toThrow(/planner/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
