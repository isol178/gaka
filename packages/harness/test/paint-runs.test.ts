import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ActivePaint,
  PaintRefused,
  PaintRuns,
  startOptions,
} from "../src/serve/paint-runs.ts";
import { listRuns } from "../src/serve/runs.ts";
import { cassette } from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "gaka-paint-runs-"));
  cleanup.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

const WORKFLOW = "claude-haiku-5-5-workflow";
const request = (over: Record<string, unknown> = {}) => ({
  brief: "A quiet mountain lake at dawn",
  painter: WORKFLOW,
  critic: WORKFLOW,
  iterations: 3,
  width: 256,
  height: 192,
  noCompare: true,
  noComposition: true,
  ...over,
});
const refusedWith = (f: () => unknown) => {
  try {
    f();
  } catch (err) {
    expect(err).toBeInstanceOf(PaintRefused);
    return { status: (err as PaintRefused).status, message: (err as Error).message };
  }
  throw new Error("not refused");
};

/** Stands in for the Claude Code workflow, answering from a cassette. */
function answerFrom(dir: string, name: string) {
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
  }, 10);
  cleanup.push(() => clearInterval(timer));
}

const until = async (check: () => boolean, ms = 60_000) => {
  for (const end = Date.now() + ms; !check(); ) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

const runs = (runsDir: string, env: NodeJS.ProcessEnv = {}) => {
  const r = new PaintRuns({
    runsDir,
    env: { ...process.env, GAKA_MAILBOX_POLL_MS: "10", ...env },
  });
  cleanup.push(() => r.close());
  return r;
};
const ended = (a: ActivePaint) => () => a.ended !== undefined;

describe("reading a start request", () => {
  it("takes only what the start screen offers, into a new folder under runs/", () => {
    const o = startOptions(
      request({ out: "/etc", style: "/etc/passwd", budgetUsd: 0.5, approvePlan: true }),
      "/r",
      "/r/new",
    );
    expect(o.out).toBe("/r/new");
    expect(o).not.toHaveProperty("style");
    expect(o).toMatchObject({ budgetUsd: 0.5, approvePlan: true, compare: false, scripts: true });
    expect(refusedWith(() => startOptions(request({ brief: " " }), "/r", "/r/x")).message).toBe(
      "お題を入力してください",
    );
    expect(refusedWith(() => startOptions(request({ iterations: 0 }), "/r", "/r/x")).status).toBe(
      400,
    );
    expect(
      refusedWith(() =>
        startOptions(request({ from: { run: "../x", iteration: 1 } }), "/r", "/r/x"),
      ).status,
    ).toBe(404);
  });
});

describe("a run started from the pages", () => {
  it("refuses a billed model without a budget, before anything starts", () => {
    const dir = tempDir();
    const r = runs(dir, { ANTHROPIC_API_KEY: "test" });
    const refused = refusedWith(() => r.start(request({ painter: "claude-haiku-5-5" })));
    expect(refused.message).toContain("予算の上限");
    expect(r.state()).toBeUndefined();
    expect(listRuns(dir)).toEqual([]);
  });

  it("asks through the page, refuses stale answers and a second start, and paints to the end", async () => {
    const dir = tempDir();
    const r = runs(dir);
    const a = r.start(request({ approvePlan: true }));
    answerFrom(join(dir, a.run, "mailbox"), "landscape-planned");
    expect(refusedWith(() => r.start(request())).status).toBe(409);
    await until(() => a.question !== undefined);
    const q = a.question;
    expect(q?.kind).toBe("plan");
    expect(a.log.join("\n")).toContain("/gaka-paint");
    // An answer for another run or another question does not reach the run.
    expect(
      refusedWith(() => r.answer({ run: "other", question: q?.id, answer: { verdict: "approve" } }))
        .status,
    ).toBe(409);
    expect(
      refusedWith(() =>
        r.answer({ run: a.run, question: (q?.id ?? 0) + 1, answer: { verdict: "approve" } }),
      ).status,
    ).toBe(409);
    expect(refusedWith(() => r.answer({ run: a.run, question: q?.id, answer: "yes" })).status).toBe(
      400,
    );
    r.answer({ run: a.run, question: q?.id, answer: { verdict: "approve" } });
    expect(
      refusedWith(() => r.answer({ run: a.run, question: q?.id, answer: { verdict: "approve" } }))
        .status,
    ).toBe(409);
    await until(ended(a));
    expect(a.ended?.status).toBe("done");
    const session = JSON.parse(readFileSync(join(dir, a.run, "session.json"), "utf8"));
    expect(session.planReviews).toEqual([{ round: 1, verdict: "approve" }]);
    expect(listRuns(dir)[0]).toMatchObject({ name: a.run });
  }, 90_000);

  it("stops at the next break when asked", async () => {
    const dir = tempDir();
    const r = runs(dir);
    const a = r.start(request());
    answerFrom(join(dir, a.run, "mailbox"), "landscape-planned");
    await until(() => existsSync(join(dir, a.run, "iter-01.json")));
    r.stop({ run: a.run, mode: "break" });
    await until(ended(a));
    expect(a.ended?.status).toBe("stopped");
    expect(existsSync(join(dir, a.run, "iter-02.json"))).toBe(false);
    // The pages may start another run once this one has ended.
    expect(() => r.stop({ run: a.run, mode: "break" })).toThrow(PaintRefused);
  }, 90_000);

  it("ends the child at once, and the history shows the run as interrupted", async () => {
    const dir = tempDir();
    const r = runs(dir);
    const a = r.start(request());
    // Nobody answers: the run waits on the Planner's call.
    await until(() => existsSync(join(dir, a.run, "mailbox", "001")));
    await until(() => existsSync(join(dir, a.run, "progress.json")));
    r.stop({ run: a.run, mode: "now" });
    await until(ended(a));
    expect(a.ended?.status).toBe("interrupted");
    // The workflow is told not to wait for more.
    expect(existsSync(join(dir, a.run, "mailbox", "closed"))).toBe(true);
    expect(listRuns(dir)[0]?.state).toBe("interrupted");
  }, 90_000);
});
