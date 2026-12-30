import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatProgressLine,
  type Progress,
  progressWriter,
  runSession,
  ScriptedAdapter,
  type SessionConfig,
  SessionError,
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

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "gaka-progress-"));
  dirs.push(d);
  return d;
}

function plannedConfig(extra: Partial<SessionConfig> = {}): SessionConfig {
  const c = cassette("landscape-planned");
  return {
    ...BASE,
    planner: new ScriptedAdapter(profile("scripted"), c.planner ?? []),
    painter: new ScriptedAdapter(profile("scripted"), c.painter),
    critic: new ScriptedAdapter(profile("scripted"), c.critic),
    ...extra,
  };
}

function readProgress(dir: string): Progress {
  return JSON.parse(readFileSync(join(dir, "progress.json"), "utf8")) as Progress;
}

describe("session events", () => {
  it("reports each step in order, with the layers each render changed", async () => {
    const events: SessionEvent[] = [];
    const record = await runSession(plannedConfig({ onEvent: (e) => events.push(e) }));

    // Usage events come with every reply; the tests in usage.test.ts follow them.
    expect(events.filter((e) => e.type !== "usage").map((e) => e.type)).toEqual([
      "start",
      "planning",
      "planned",
      "painting",
      "painted",
      "iteration",
      "painting",
      "painted",
      "iteration",
      "end",
    ]);
    const changed = events.flatMap((e) => (e.type === "iteration" ? [e.changed] : []));
    expect(changed).toEqual([["sky", "mountains", "water"], ["mountains"]]);
    const end = events.at(-1);
    expect(end?.type === "end" && end.record).toBe(record);
  });

  it("keeps painting when a listener throws", async () => {
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const record = await runSession(
      plannedConfig({
        onEvent: () => {
          throw new Error("display broke");
        },
      }),
    );
    expect(record.status).toBe("done");
    expect(warn).toHaveBeenCalled();
  });

  it("sends the end event with the error before throwing", async () => {
    const c = cassette("landscape-planned");
    const events: SessionEvent[] = [];
    const run = runSession({
      ...BASE,
      painter: new ScriptedAdapter(profile("scripted"), []),
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      onEvent: (e) => events.push(e),
    });
    await expect(run).rejects.toBeInstanceOf(SessionError);
    const end = events.at(-1);
    expect(end?.type).toBe("end");
    expect(end?.type === "end" && end.error).toMatch(/ran out of turns/);
  });
});

describe("progressWriter", () => {
  it("keeps progress.json and latest.png current while the session runs", async () => {
    const dir = tempDir();
    const write = progressWriter(dir);
    const seen: Progress[] = [];
    let latestMatched = false;
    const record = await runSession(
      plannedConfig({
        outDir: dir,
        onEvent: (e) => {
          write(e);
          if (e.type === "painted" && e.iteration === 2) {
            seen.push(readProgress(dir));
            // Asserted below: a failed expect in here would be swallowed as a listener warning.
            latestMatched = readFileSync(join(dir, "latest.png")).equals(e.png);
          }
        },
      }),
    );

    expect(latestMatched).toBe(true);
    // Mid-run: the second render is drawn and the Critic is looking at it.
    expect(seen).toEqual([
      expect.objectContaining({
        phase: "critiquing",
        iteration: 2,
        scores: [6],
        changed: ["mountains"],
        lastIterationImage: "iter-01.png",
      }),
    ]);

    expect(readProgress(dir)).toEqual({
      runId: expect.any(String),
      phaseSince: expect.any(String),
      brief: BASE.brief,
      phase: "done",
      iteration: 2,
      maxIterations: 4,
      scores: [6, 8],
      changed: ["mountains"],
      lastIterationImage: "iter-02.png",
      models: record.models,
      calls: record.calls,
      spentUsd: 0,
      pid: process.pid,
      plan: record.plan,
    });
    expect(record.iterations).toHaveLength(2);
    expect(
      readFileSync(join(dir, "latest.png")).equals(readFileSync(join(dir, "iter-02.png"))),
    ).toBe(true);
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("records the error when the session aborts", async () => {
    const dir = tempDir();
    const c = cassette("landscape-planned");
    await expect(
      runSession({
        ...BASE,
        painter: new ScriptedAdapter(profile("scripted"), []),
        critic: new ScriptedAdapter(profile("scripted"), c.critic),
        outDir: dir,
        onEvent: progressWriter(dir),
      }),
    ).rejects.toBeInstanceOf(SessionError);
    const p = readProgress(dir);
    expect(p.phase).toBe("error");
    expect(p.error).toMatch(/ran out of turns/);
    expect(existsSync(join(dir, "latest.png"))).toBe(false);
  });
});

describe("formatProgressLine", () => {
  it("gives one short line per step", async () => {
    const lines: string[] = [];
    await runSession(
      plannedConfig({
        onEvent: (e) => {
          const line = formatProgressLine(e, 4);
          if (line !== undefined) lines.push(line);
        },
      }),
    );
    expect(lines[0]).toBe("計画を立てています…");
    expect(lines[1]).toBe("計画: sky, mountains, water");
    expect(lines[2]).toBe("反復 1/4: 描いています…");
    expect(lines[3]).toMatch(
      /^反復 1\/4: 6 点 \/ 描いた: sky, mountains, water \/ 次: mountains: /,
    );
    expect(lines[3]?.length).toBeLessThanOrEqual(120);
    expect(lines[4]).toBe("反復 2/4: 描いています…");
    expect(lines[5]).toBe("反復 2/4: 8 点 / 描いた: mountains / 次: 完成");
    expect(lines[6]).toBe("完成（2 反復、8 点）");
    expect(lines).toHaveLength(7);
  });
});
