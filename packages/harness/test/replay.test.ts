import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadReplayCase,
  REPO_ROOT,
  replaySession,
  runSession,
  ScriptedAdapter,
  SlowAdapter,
} from "../src/index.ts";
import { CANVAS, cassette, profile, profiles } from "./helpers.ts";

const SUITE = join(REPO_ROOT, "evals/suites/replay.json");

describe("SlowAdapter", () => {
  it("waits before each reply and changes nothing in it", async () => {
    const turns = [{ text: "hello", usage: { inputTokens: 3, outputTokens: 1 } }];
    const req = { system: "s", prompt: "p" };
    const plain = await new ScriptedAdapter(profile("scripted"), turns).complete(req);
    const slow = new SlowAdapter(new ScriptedAdapter(profile("scripted"), turns), 40);
    const started = performance.now();
    const res = await slow.complete(req);
    expect(performance.now() - started).toBeGreaterThanOrEqual(35);
    expect(res).toEqual(plain);
    expect(slow.profile.id).toBe("scripted");
  });
});

describe("loadReplayCase", () => {
  it("reads a replay case's cassette and settings", () => {
    expect(loadReplayCase(SUITE, "planner-goes-back-to-the-version-before")).toEqual({
      brief: "A quiet mountain lake at dawn",
      cassette: "evals/cassettes/requirements-planner-goes-back.json",
      condition: "B",
      requirements: true,
      compare: true,
    });
  });

  it("refuses a case that needs answers or files the command does not give", () => {
    expect(() => loadReplayCase(SUITE, "plan-revised-then-approved")).toThrow(/planReviews/);
    expect(() => loadReplayCase(SUITE, "no-such-case")).toThrow(/no case/);
  });
});

describe("replaySession", () => {
  it("plays a case as the replay eval does, with the scripted models", async () => {
    const setup = loadReplayCase(SUITE, "planner-goes-back-to-the-version-before");
    const c = cassette("requirements-planner-goes-back");
    const cfg = replaySession(setup, c, profiles, { canvas: CANVAS, delayMs: 0 });
    const record = await runSession(cfg);
    expect(record.status).toBe("done");
    expect(record.iterations.map((it) => it.base ?? null)).toEqual([null, null, 1]);
    expect(record.models?.painter.profile).toBe("scripted");
  });
});

describe("gaka replay", () => {
  it("fails, with the reason in the recap, when the replay breaks off", () => {
    const dir = mkdtempSync(join(tmpdir(), "gaka-replay-"));
    try {
      const cassetteFile = join(dir, "short.json");
      writeFileSync(cassetteFile, JSON.stringify({ painter: [], critic: [] }));
      const out = join(dir, "run");
      const r = spawnSync(
        join(REPO_ROOT, "node_modules/.bin/tsx"),
        [
          join(REPO_ROOT, "packages/harness/src/cli.ts"),
          "replay",
          "--cassette",
          cassetteFile,
          "--brief",
          "x",
          "--interval-ms",
          "0",
          "--out",
          out,
        ],
        { encoding: "utf8" },
      );
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("ran out of turns");
      expect(readFileSync(join(out, "recap.md"), "utf8")).toContain("ran out of turns");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
