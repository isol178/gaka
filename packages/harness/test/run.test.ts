import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PaintOptions, PaintSetupError, preparePaint, runPaint } from "../src/run.ts";
import { cassette } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "gaka-run-"));
  dirs.push(d);
  return d;
};

const WORKFLOW = "claude-haiku-5-5-workflow";
const base = (over: Partial<PaintOptions> = {}): PaintOptions => ({
  brief: "A quiet mountain lake at dawn",
  painter: WORKFLOW,
  critic: WORKFLOW,
  condition: "B",
  iterations: 3,
  retries: 2,
  imageBudget: 4000,
  width: 256,
  height: 192,
  seed: 42,
  compare: false,
  composition: false,
  scripts: false,
  out: join(tempDir(), "run"),
  ...over,
});
const refused = (o: PaintOptions) => {
  try {
    preparePaint(o, { env: {} });
  } catch (err) {
    expect(err).toBeInstanceOf(PaintSetupError);
    return (err as Error).message;
  }
  throw new Error("not refused");
};

/** Stands in for the Claude Code workflow: answers each request from a cassette. */
function answerFrom(dir: string, name: string): () => void {
  const c = cassette(name);
  const left = { planner: [...(c.planner ?? [])], painter: [...c.painter], critic: [...c.critic] };
  let n = 1;
  const timer = setInterval(() => {
    const at = join(dir, String(n).padStart(3, "0"));
    if (!existsSync(at)) return;
    const { role } = JSON.parse(readFileSync(join(at, "request.json"), "utf8"));
    writeFileSync(join(at, "reply.txt"), left[role as keyof typeof left].shift()?.text ?? "");
    writeFileSync(join(at, "done"), "");
    n++;
  }, 5);
  return () => clearInterval(timer);
}

describe("preparePaint", () => {
  it("refuses what gaka paint refuses, before any call", () => {
    expect(refused(base({ painter: "nope" }))).toContain("unknown profile 'nope'");
    const { brief: _, ...noBrief } = base();
    expect(refused(noBrief)).toContain("a brief is needed");
    expect(refused(base({ note: "x" }))).toContain("needs --from");
    expect(refused(base({ budgetUsd: 1 }))).toContain("cannot be used with a -workflow profile");
    expect(refused(base({ budgetUsd: 0 }))).toContain("must be above 0");
    expect(refused(base({ maxOps: 0.5 }))).toContain("whole numbers");
    expect(refused(base({ approvePlan: true, noPlanner: true }))).toContain("needs a Planner");
    // A billed model running unattended needs a spending limit.
    expect(refused(base({ painter: "scripted-priced", auto: true }))).toContain(
      "--auto needs --budget-usd",
    );
  });

  it("lets a run of workflow roles go unattended without a budget", () => {
    const setup = preparePaint(base({ auto: true }), { env: {} });
    expect(setup.unmetered).toEqual([true, true, true]);
    expect(setup.profiles.planner?.id).toBe(WORKFLOW);
  });
});

describe("runPaint", () => {
  it("paints to the end and writes the record, the cassette and the recap", async () => {
    const setup = preparePaint(base(), { env: {}, mailboxPollMs: 5 });
    const stop = answerFrom(setup.mailboxDir, "landscape-planned");
    const atExit = process.listenerCount("exit");
    try {
      const events: string[] = [];
      const result = await runPaint(setup, { onEvent: (e) => events.push(e.type) });
      expect(result.record.status).toBe("done");
      expect(result.costUsd).toBeUndefined();
      expect(events).toContain("iteration");
      for (const f of ["session.json", "cassette.json", "recap.md", "progress.json"]) {
        expect(existsSync(join(setup.outDir, f))).toBe(true);
      }
      expect(existsSync(join(setup.mailboxDir, "closed"))).toBe(true);
      // Closed once: the folder may be gone by the time the process ends.
      expect(process.listenerCount("exit")).toBe(atExit);
    } finally {
      stop();
    }
  });

  it("offers the script op when asked, and says so for a replay", async () => {
    const setup = preparePaint(base({ scripts: true, noPlanner: true, iterations: 1 }), {
      env: {},
      mailboxPollMs: 5,
    });
    const stop = answerFrom(setup.mailboxDir, "script-past-the-edge");
    try {
      const { record } = await runPaint(setup);
      expect(record.scripts).toBe(true);
      expect(record.iterations[0]?.metrics.scripts).toHaveLength(1);
      const system = readFileSync(join(setup.mailboxDir, "001", "system.md"), "utf8");
      expect(system).toContain('"const":"script"');
      const saved = JSON.parse(readFileSync(join(setup.outDir, "cassette.json"), "utf8"));
      expect(saved.description).toContain("replay with scripts: true");
    } finally {
      stop();
    }
  });

  it("stops at the next break when asked, keeping what was painted", async () => {
    const setup = preparePaint(base(), { env: {}, mailboxPollMs: 5 });
    const stop = answerFrom(setup.mailboxDir, "landscape-planned");
    const ask = new AbortController();
    try {
      const result = await runPaint(setup, {
        signal: ask.signal,
        onEvent: (e) => {
          if (e.type === "iteration") ask.abort();
        },
      });
      expect(result.record.status).toBe("stopped");
      expect(result.record.iterations).toHaveLength(1);
      expect(readFileSync(result.recapPath, "utf8")).toContain("途中で止めて終了");
      const saved = JSON.parse(readFileSync(join(setup.outDir, "cassette.json"), "utf8"));
      expect(saved.description).toContain("status stopped");
    } finally {
      stop();
    }
  });
});
