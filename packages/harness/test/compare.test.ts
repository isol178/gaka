import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatProgressLine,
  type Progress,
  parseVote,
  progressWriter,
  renderRecap,
  runSession,
  ScriptedAdapter,
  type SessionEvent,
  verdictOf,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const vote = (better: string) => JSON.stringify({ better, reason: "clearer lake" });

async function run(
  replies: string[],
  opts: { imageTokenBudget?: number; compare?: boolean; note?: string } = {},
) {
  const c = cassette("landscape-multi-layer");
  const critic = new ScriptedAdapter(profile("scripted"), [
    ...c.critic,
    ...replies.map((text) => ({ text })),
  ]);
  const events: SessionEvent[] = [];
  const record = await runSession({
    brief: "b",
    canvas: CANVAS,
    painter: new ScriptedAdapter(profile("scripted"), c.painter),
    critic,
    maxIterations: 2,
    maxRetries: 1,
    observation: "B",
    imageTokenBudget: opts.imageTokenBudget ?? 10_000,
    compare: opts.compare ?? true,
    style: { source: "m", text: "Rough strokes are welcome." },
    onEvent: (e) => events.push(e),
    ...(opts.note !== undefined
      ? { notes: () => [{ text: opts.note ?? "", at: "2026-01-01T00:00:00.000Z" }] }
      : {}),
  });
  return { record, critic, events };
}

describe("comparing a revision with the version before it", () => {
  it("maps each reply to a version and needs both orders to agree", () => {
    const pick = (first: "previous" | "current", better: string) => {
      const r = parseVote(first)(vote(better));
      if (!r.ok) throw new Error(r.errors.join());
      return r.value;
    };
    const a = pick("previous", "second");
    expect(a.pick).toBe("current");
    expect(verdictOf([a, pick("current", "first")])).toBe("better");
    expect(verdictOf([pick("previous", "first"), pick("current", "second")])).toBe("worse");
    expect(verdictOf([a, pick("current", "second")])).toBe("tie");
    expect(verdictOf([a, pick("current", "same")])).toBe("tie");
    expect(verdictOf([a])).toBe("failed");
    expect(parseVote("previous")(vote("third")).ok).toBe(false);
  });

  it("asks twice with the images swapped, from the second version on, and shows the result", async () => {
    const { record, critic, events } = await run([vote("second"), vote("first")]);
    expect(record.iterations.map((it) => it.comparison?.verdict)).toEqual([undefined, "better"]);
    const [a, b] = critic.requests.slice(2);
    expect(a?.prompt).toContain("Rough strokes are welcome.");
    expect(a?.images).toHaveLength(2);
    expect(b?.images?.map((im) => im.png)).toEqual(a?.images?.map((im) => im.png).reverse());
    const lines = events.map((e) => formatProgressLine(e, 2) ?? "").join("\n");
    expect(lines).toContain("前の版との比較: 良くなった");
    const dir = mkdtempSync(join(tmpdir(), "gaka-compare-"));
    try {
      events.forEach(progressWriter(dir));
      const p = JSON.parse(readFileSync(join(dir, "progress.json"), "utf8")) as Progress;
      expect(p.comparisons).toEqual([null, "better"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(renderRecap(record)).toContain("- 反復 2: 良くなった。clearer lake / clearer lake");
  });

  it("tells the Critic what the person asked for along the way", async () => {
    const { critic } = await run([vote("second"), vote("first")], { note: "Make it night." });
    const prompts = critic.requests.map((r) => r.prompt);
    expect(prompts[0]).not.toContain("Make it night.");
    expect(prompts).toHaveLength(4);
    for (const p of prompts.slice(1)) expect(p).toContain("1. Make it night.");
  });

  it("records a failed comparison without ending the run", async () => {
    // Each order gets one retry; the second order never gives a usable reply.
    const { record } = await run([vote("second"), "nonsense", "nonsense"]);
    expect(record.status).toBe("done");
    expect(record.iterations).toHaveLength(2);
    expect(record.iterations[1]?.comparison).toMatchObject({ verdict: "failed" });
    expect(record.iterations[1]?.comparison?.error).toBeTruthy();
  });

  it("is skipped when turned off or when two images do not fit the budget", async () => {
    const off = await run([], { compare: false });
    const one = off.record.usage.critic.imageTokens / 2;
    const tight = await run([], { imageTokenBudget: Math.ceil(one * 1.5) });
    for (const r of [off, tight]) {
      expect(r.critic.requests).toHaveLength(2);
      expect(r.record.iterations[1]).not.toHaveProperty("comparison");
    }
  });
});
