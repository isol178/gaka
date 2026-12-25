import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Cassette,
  loadProfiles,
  MODEL_PROFILES_DIR,
  REPO_ROOT,
  runSession,
  ScriptedAdapter,
} from "@gaka/harness";
import { describe, expect, it } from "vitest";
import {
  type Case,
  loadSuite,
  type RunContext,
  runCase,
  SUITES_DIR,
  summarize,
} from "../src/index.ts";

const ctx = (env: NodeJS.ProcessEnv = {}): RunContext => ({
  suite: "test",
  profiles: loadProfiles(MODEL_PROFILES_DIR),
  env,
  spentUsd: 0,
  maxCostUsd: 1,
});

describe("suites", () => {
  it.each(readdirSync(SUITES_DIR))("%s is a valid suite", (f) => {
    expect(() => loadSuite(join(SUITES_DIR, f))).not.toThrow();
  });
});

describe("runCase", () => {
  const replay = (expect: Extract<Case, { kind: "replay-session" }>["expect"]): Case => ({
    id: "r",
    kind: "replay-session",
    brief: "b",
    cassette: "evals/cassettes/landscape-retry.json",
    condition: "B",
    expect,
  });

  it("fails a replay case whose expectation is not met (the gate can actually fail)", async () => {
    const [r] = await runCase(replay({ iterations: 3 }), ctx());
    expect(r?.pass).toBe(false);
    expect(r?.errors[0]).toMatch(/iterations 2 != 3/);
  });

  it("reports a missing cassette as a failure instead of throwing", async () => {
    const [r] = await runCase(
      { ...replay({}), cassette: "evals/cassettes/nope.json" } as Case,
      ctx(),
    );
    expect(r?.pass).toBe(false);
  });

  it("skips live cells when API keys are absent", async () => {
    const rs = await runCase(
      {
        id: "live",
        kind: "live-session",
        brief: "b",
        pairs: [{ painter: "claude-haiku-5-5", critic: "claude-opus-5-5" }],
        conditions: ["A", "B"],
      },
      ctx({}),
    );
    expect(rs).toHaveLength(2);
    expect(rs.every((r) => r.skipped?.includes("ANTHROPIC_API_KEY"))).toBe(true);
  });

  it("skips Agent Platform cells when the Google Cloud project is not set", async () => {
    const rs = await runCase(
      {
        id: "live",
        kind: "live-session",
        brief: "b",
        pairs: [{ painter: "claude-haiku-5-5-gcp", critic: "gemini-4-carbon-gcp" }],
        conditions: ["A"],
      },
      ctx({}),
    );
    expect(rs[0]?.skipped).toBe("missing env GOOGLE_CLOUD_PROJECT");
  });

  it("a missing judge key never turns into a case-level (gating) failure", async () => {
    const rs = await runCase(
      {
        id: "live",
        kind: "live-session",
        brief: "b",
        pairs: [{ painter: "gemini-4-carbon", critic: "gemini-4-carbon" }],
        conditions: ["A"],
        judge: "claude-opus-5-5",
      },
      ctx({}),
    );
    expect(rs).toHaveLength(1);
    expect(rs[0]?.variant).toBeDefined();
    expect(rs[0]?.skipped).toMatch(/GEMINI_API_KEY/);
  });

  it("stops launching live runs once the cost guard is hit", async () => {
    const c = { ...ctx({ ANTHROPIC_API_KEY: "x" }), spentUsd: 2 };
    const rs = await runCase(
      {
        id: "live",
        kind: "live-session",
        brief: "b",
        pairs: [{ painter: "claude-haiku-5-5", critic: "claude-haiku-5-5" }],
        conditions: ["A"],
      },
      c,
    );
    expect(rs[0]?.skipped).toMatch(/cost guard/);
  });
});

describe("live runs save replay cassettes", () => {
  it("records every role's replies from an OpenAI-compatible server and the cassette replays", async () => {
    const source = JSON.parse(
      readFileSync(join(REPO_ROOT, "evals/cassettes/landscape-planned.json"), "utf8"),
    ) as Cassette;
    const queues: Record<string, string[]> = {
      Planner: (source.planner ?? []).map((t) => t.text),
      Painter: source.painter.map((t) => t.text),
      Critic: source.critic.map((t) => t.text),
    };
    // A stand-in for a local model server (e.g. Ollama): answers by role, in cassette order.
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => {
        body += d;
      });
      req.on("end", () => {
        const system: string = JSON.parse(body).messages[0].content;
        const role = /You are the (\w+)/.exec(system)?.[1] ?? "";
        const text = queues[role]?.shift() ?? "";
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            choices: [{ message: { content: text }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const cassetteDir = mkdtempSync(join(tmpdir(), "gaka-cassettes-"));
    try {
      const c = ctx();
      const local = c.profiles.get("local-ollama");
      if (!local) throw new Error("missing local-ollama profile");
      c.profiles.set("mock-local", {
        ...local,
        id: "mock-local",
        baseUrl: `http://127.0.0.1:${port}/v1`,
      });
      c.cassetteDir = cassetteDir;
      const [r] = await runCase(
        {
          id: "lake",
          kind: "live-session",
          brief: "A quiet mountain lake at dawn",
          pairs: [{ planner: "mock-local", painter: "mock-local", critic: "mock-local" }],
          conditions: ["B"],
          canvas: { width: 256, height: 192, seed: 42 },
        },
        c,
      );
      expect(r?.pass).toBe(true);
      expect(r?.variant).toBe("mock-local>mock-local/mock-local/B#1");
      expect(r?.metrics.planned).toBe(true);

      const files = readdirSync(join(cassetteDir, "test", "lake"));
      expect(files).toEqual(["mock-local_mock-local_mock-local_B_1.json"]);
      const saved = JSON.parse(
        readFileSync(join(cassetteDir, "test", "lake", files[0] ?? ""), "utf8"),
      ) as Cassette;
      expect(saved.planner).toHaveLength(2);
      expect(saved.painter[0]?.usage).toEqual({ inputTokens: 100, outputTokens: 20 });

      const scripted = c.profiles.get("scripted");
      if (!scripted) throw new Error("missing scripted profile");
      const replayed = await runSession({
        brief: "A quiet mountain lake at dawn",
        canvas: { width: 256, height: 192, seed: 42 },
        planner: new ScriptedAdapter(scripted, saved.planner ?? []),
        painter: new ScriptedAdapter(scripted, saved.painter),
        critic: new ScriptedAdapter(scripted, saved.critic),
        maxIterations: 5,
        maxRetries: 2,
        observation: "B",
        imageTokenBudget: 4000,
      });
      expect(replayed.status).toBe("done");
      expect(replayed.iterations).toHaveLength(2);
    } finally {
      server.close();
      rmSync(cassetteDir, { recursive: true, force: true });
    }
  });
});

describe("summarize", () => {
  it("averages live cells per suite/case/pair/condition and excludes skipped runs", () => {
    const base = { suite: "s", caseId: "c", errors: [], durationMs: 1 };
    const s = summarize(
      "id",
      ["live"],
      [
        { ...base, variant: "p/q/A#1", pass: true, metrics: { judgeScore: 6, costUsd: 0.1 } },
        { ...base, variant: "p/q/A#2", pass: false, metrics: { judgeScore: 8, costUsd: 0.3 } },
        { ...base, variant: "p/q/B#1", pass: false, skipped: "x", metrics: {} },
      ],
    );
    expect(s.cells["s/c:p/q/A"]).toMatchObject({
      runs: 2,
      judgeScore: 7,
      costUsd: 0.2,
      invalidRate: 0.5,
    });
    expect(s.cells["s/c:p/q/B"]).toBeUndefined();
    expect(s.skipped).toBe(1);
  });
});
