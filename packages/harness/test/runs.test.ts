import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type RunDetail, type RunSummary, Runs, startWatchServer } from "../src/index.ts";
import { recordText } from "../src/json.ts";
import { feedbackSummary } from "../src/serve/feedback-route.ts";
import { KeptFiles } from "../src/serve/kept-files.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "gaka-runs-"));
  cleanup.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}
function open(dir: string, cacheDir: string): Runs {
  const kept = new KeptFiles(cacheDir);
  cleanup.push(() => kept.close());
  return new Runs(dir, kept);
}

const drawn = [
  [0, 0.12345, 0.5, 0.01, 0.2, 0.6, 0.02],
  [1, 0.3, 0.4, 0.01],
];
const painting = (color: string) => ({
  version: "0.1",
  canvas: { width: 64, height: 48, seed: 1 },
  layers: [
    {
      id: "rain",
      ops: [
        { op: "fill", color },
        { op: "script", palette: ["#ffffff"], code: ["return drawn;"], drawn },
      ],
    },
  ],
});
const usage = { inputTokens: 0, outputTokens: 0, imageTokens: 0 };
const record = (over: object = {}) => ({
  brief: "Rain",
  observation: "B",
  status: "done",
  plannerAttempts: 0,
  iterations: [1, 2].map((index) => ({
    index,
    painting: painting("#224466"),
    critique: { score: index + 5, done: index === 2, fixes: [] },
    ...(index === 2 ? { comparison: { verdict: "better", votes: [] } } : {}),
  })),
  usage: { planner: usage, painter: usage, critic: usage },
  finalPainting: painting("#224466"),
  finalScore: 7,
  ...over,
});
const progress = (phase: string, over: object = {}) => ({
  runId: "r1",
  brief: "Rain",
  phase,
  scores: [6],
  pid: process.pid,
  ...over,
});

/** A runs folder with one run, and how to write its files. */
function oneRun() {
  const dir = tempDir();
  const run = join(dir, "a");
  mkdirSync(run);
  const write = (file: string, value: unknown) =>
    writeFileSync(join(run, file), typeof value === "string" ? value : recordText(value));
  return { dir, run, write };
}

describe("the text of a record", () => {
  it("reads back the same, with each line of a script on one line", () => {
    const value = record({ brief: 'A "quoted" brief\nwith $1 and \\ in it' });
    const text = recordText(value);
    expect(JSON.parse(text)).toEqual(value);
    const lines = text.split("\n").map((l) => l.trim());
    expect(lines).toContain("[0,0.12345,0.5,0.01,0.2,0.6,0.02],");
    expect(lines).toContain("[1,0.3,0.4,0.01]");
    // Nothing else is written another way than before.
    const plain = { ...value, iterations: [], finalPainting: undefined };
    expect(recordText(plain)).toBe(`${JSON.stringify(plain, null, 2)}\n`);
  });
});

describe("what is kept of the runs", () => {
  it("follows a run from its start to its end, and a new one in the same folder", async () => {
    const { dir, write } = oneRun();
    const runs = open(dir, tempDir());
    const now = async () => (await runs.list())[0];
    write("progress.json", progress("painting"));
    expect(await now()).toMatchObject({ state: "painting", running: true, iterations: 1 });
    write("progress.json", progress("critiquing", { pid: 2 ** 30 }));
    expect(await now()).toMatchObject({ state: "interrupted", running: false });
    write("session.json", record());
    write("progress.json", progress("done", { scores: [6, 7] }));
    expect(await now()).toMatchObject({ state: "done", iterations: 2, finalScore: 7 });
    write("session.json", record({ finalScore: 6.5 }));
    expect(await now()).toMatchObject({ finalScore: 6.5 });
    write("progress.json", progress("painting", { runId: "r2", brief: "Sun", scores: [] }));
    expect(await now()).toMatchObject({ brief: "Sun", running: true, finalScore: null });
  });

  it("notices that the process of a run has gone although no file changed", async () => {
    const { dir, run, write } = oneRun();
    const { pid: _, ...noPid } = progress("painting");
    write("progress.json", noPid);
    const runs = open(dir, tempDir());
    expect((await runs.list())[0]?.running).toBe(true);
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(join(run, "progress.json"), old, old);
    expect((await runs.list())[0]).toMatchObject({ running: false, state: "interrupted" });
  });

  it("reads a record once, also for the next server, and never keeps a broken one", async () => {
    const { dir, run, write } = oneRun();
    const cacheDir = tempDir();
    write("session.json", '{"brief": "Rain", "iterations": [');
    const runs = open(dir, cacheDir);
    expect((await runs.list())[0]).toMatchObject({ name: "a", state: null });
    write("session.json", record());
    const [first] = await runs.list();
    expect(first).toMatchObject({ state: "done", finalScore: 7 });
    const kept = join(cacheDir, "runs");
    expect(readdirSync(kept)).toHaveLength(1);
    const text = readFileSync(join(kept, readdirSync(kept)[0] ?? ""), "utf8");
    expect(text).not.toContain("painting");
    // Changed on disk behind its back: what comes is what was kept, so the record was not read.
    writeFileSync(join(kept, readdirSync(kept)[0] ?? ""), text.replace('"done"', '"budget"'));
    expect(await runs.list()).toEqual([first]);
    expect((await open(dir, cacheDir).list())[0]?.state).toBe("budget");
    // A folder that has gone, and what was read from it.
    rmSync(run, { recursive: true });
    expect(await runs.list()).toEqual([]);
  });

  it("counts new feedback at once", async () => {
    const { dir, run, write } = oneRun();
    write("session.json", record());
    const runs = open(dir, tempDir());
    expect(await feedbackSummary(runs)).toMatchObject({ ratings: 0, preferences: 0 });
    const line = { id: "1", at: "", kind: "preference", versions: [1, 2], picked: 2 };
    appendFileSync(join(run, "feedback.jsonl"), `${JSON.stringify(line)}\n`);
    expect(await feedbackSummary(runs)).toEqual({
      ratings: 0,
      preferences: 1,
      agreement: { agree: 1, total: 1 },
    });
  });
});

describe("the answers a page asks for again and again", () => {
  it("are sent only when they changed, and without the lines of the scripts", async () => {
    const { dir, run, write } = oneRun();
    write("session.json", record());
    write("progress.json", progress("done"));
    writeFileSync(join(run, "iter-01.json"), recordText(record().iterations[0]));
    const s = await startWatchServer({ runsDir: dir, port: 0, cacheDir: tempDir() });
    cleanup.push(() => s.close());
    const get = (path: string, etag?: string | null) =>
      fetch(new URL(path, s.url), etag ? { headers: { "if-none-match": etag } } : {});

    const detail = await get("/api/runs/a");
    const text = await detail.text();
    expect(text).not.toContain('"drawn":');
    const read = JSON.parse(text) as RunDetail;
    const whole = JSON.parse(readFileSync(join(run, "session.json"), "utf8"));
    const undrawn = JSON.parse(JSON.stringify(whole, (k, v) => (k === "drawn" ? undefined : v)));
    expect(read.record).toEqual(undrawn);
    expect(read.progress).toEqual(progress("done"));
    expect(read.files).toEqual(["iter-01.json", "progress.json"]);
    // A version's own file still has them, to draw it from.
    expect(await (await get("/runs/a/iter-01.json")).text()).toContain('"drawn"');

    for (const path of ["/api/runs", "/api/runs/a", "/api/feedback", "/runs/a/iter-01.json"]) {
      const first = await get(path);
      const tag = first.headers.get("etag");
      expect(tag, path).toBeTruthy();
      const again = await get(path, tag);
      expect(again.status, path).toBe(304);
      expect(await again.text()).toBe("");
    }
    const tag = (await get("/api/runs")).headers.get("etag");
    write("session.json", record({ brief: "Snow" }));
    const next = await get("/api/runs", tag);
    expect(next.status).toBe(200);
    const { runs } = (await next.json()) as { runs: RunSummary[] };
    expect(runs[0]?.brief).toBe("Snow");
  });

  it("keep nothing in the folder of the runs", async () => {
    const { dir, run, write } = oneRun();
    write("session.json", record());
    const s = await startWatchServer({ runsDir: dir, port: 0, cacheDir: tempDir() });
    cleanup.push(() => s.close());
    await (await fetch(new URL("/api/runs/a", s.url))).text();
    expect(readdirSync(run)).toEqual(["session.json"]);
    expect(existsSync(join(dir, "a", "session.json"))).toBe(true);
    expect(readdirSync(dir)).toEqual(["a"]);
  });
});
