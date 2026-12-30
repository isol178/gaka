import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findRun,
  isAbandoned,
  isOwnHost,
  newestRun,
  noteInbox,
  progressWriter,
  type RunDetail,
  type RunSummary,
  runSession,
  runTime,
  ScriptedAdapter,
  STALE_PROGRESS_MS,
  startWatchServer,
  type WatchServer,
} from "../src/index.ts";
import { CANVAS, cassette, listRuns, profile, runDetail } from "./helpers.ts";

const dirs: string[] = [];
const servers: WatchServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "gaka-watch-"));
  dirs.push(d);
  return d;
}

async function paintInto(outDir: string): Promise<void> {
  const c = cassette("landscape-planned");
  await runSession({
    brief: "A quiet mountain lake at dawn",
    canvas: CANVAS,
    maxIterations: 4,
    maxRetries: 2,
    observation: "B",
    imageTokenBudget: 10_000,
    planner: new ScriptedAdapter(profile("scripted"), c.planner ?? []),
    painter: new ScriptedAdapter(profile("scripted"), c.painter),
    critic: new ScriptedAdapter(profile("scripted"), c.critic),
    outDir,
    onEvent: progressWriter(outDir),
  });
}

describe("newestRun", () => {
  it("picks the run whose progress changed last", () => {
    const runs = tempDir();
    const older = join(runs, "a");
    const newer = join(runs, "b");
    mkdirSync(older);
    mkdirSync(newer);
    writeFileSync(join(older, "progress.json"), "{}");
    writeFileSync(join(newer, "progress.json"), "{}");
    utimesSync(
      join(older, "progress.json"),
      new Date(2_000_000_000_000),
      new Date(2_000_000_000_000),
    );
    expect(newestRun(runs)).toBe(older);
    expect(newestRun(join(runs, "missing"))).toBeUndefined();
  });

  it("goes by the record files, not by the folder, which an export also changes", () => {
    const runs = tempDir();
    const old = join(runs, "old");
    const recent = join(runs, "recent");
    for (const [dir, at] of [
      [old, 1_000_000_000_000],
      [recent, 1_500_000_000_000],
    ] as const) {
      mkdirSync(dir);
      writeFileSync(join(dir, "session.json"), "{}");
      utimesSync(join(dir, "session.json"), new Date(at), new Date(at));
    }
    // Exporting from the old run makes its folder the newest one.
    mkdirSync(join(old, "exports"));
    expect(newestRun(runs)).toBe(recent);
    expect(runTime(old)).toBe(1_000_000_000_000);
  });
});

describe("startWatchServer", () => {
  it("serves the files of a run that is painted, and nothing else", async () => {
    const runs = tempDir();
    await paintInto(join(runs, "lake"));
    writeFileSync(join(runs, "lake", "cassette.json"), "{}");
    const watch = await startWatchServer({ runsDir: runs, port: 0, cacheDir: tempDir() });
    servers.push(watch);
    const get = (path: string) => fetch(new URL(path, watch.url));

    expect(watch.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    const progress = await (await get("/runs/lake/progress.json")).json();
    expect(progress).toMatchObject({ phase: "done", scores: [6, 8] });
    // Says which run it is of, so that a page can tell it from one left over in a reused folder.
    const latest = await (await get("/runs/lake/latest.json")).json();
    expect(latest).toMatchObject({ runId: progress.runId, iteration: 2, changed: ["mountains"] });
    const png = await get("/runs/lake/iter-01.png");
    expect(png.headers.get("content-type")).toBe("image/png");

    for (const path of ["/runs/lake/cassette.json", "/runs/lake/session.json", "/package.json"]) {
      expect((await get(path)).status, path).toBe(404);
    }
    expect((await fetch(new URL("/", watch.url), { method: "POST" })).status).toBe(405);
  });

  it("leads from its root to the pages, and lists a run as soon as it begins", async () => {
    const runs = tempDir();
    const watch = await startWatchServer({ runsDir: runs, port: 0, cacheDir: tempDir() });
    servers.push(watch);
    const root = await fetch(watch.url, { redirect: "manual" });
    expect(root.headers.get("location")).toBe("/app/");
    const list = async () => (await (await fetch(new URL("/api/runs", watch.url))).json()).runs;
    expect(await list()).toEqual([]);
    await paintInto(join(runs, "a"));
    await paintInto(join(runs, "b"));
    // The newest first: the one gaka watch follows.
    expect((await list()).map((r: { name: string }) => r.name)).toEqual(["b", "a"]);
  });
});

/** A GET with a Host header of our choosing, which fetch does not allow. */
function getWithHost(url: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

describe("the server's own names", () => {
  it("answers only to 127.0.0.1 and localhost on its own port", async () => {
    const s = await startWatchServer({ runsDir: tempDir(), port: 0, cacheDir: tempDir() });
    servers.push(s);
    const port = new URL(s.url).port;
    expect(isOwnHost(`127.0.0.1:${port}`, Number(port))).toBe(true);
    expect(isOwnHost(`localhost:${port}`, Number(port))).toBe(true);
    for (const host of [`evil.example:${port}`, "127.0.0.1:1", `127.0.0.1.nip.io:${port}`]) {
      expect(await getWithHost(new URL("/api/runs", s.url).href, host), host).toBe(403);
      expect(await getWithHost(new URL("/", s.url).href, host), host).toBe(403);
    }
    expect(await getWithHost(new URL("/api/runs", s.url).href, `localhost:${port}`)).toBe(200);
  });
});

describe("the runs a page can open", () => {
  /** runs/ with a finished run, one still painting, one with only progress.json and an old one. */
  async function runsDir() {
    const runs = tempDir();
    const writeRun = (name: string, file: string, value: unknown) => {
      mkdirSync(join(runs, name), { recursive: true });
      writeFileSync(join(runs, name, file), JSON.stringify(value));
    };
    await paintInto(join(runs, "2026-12-25T10-00-00-000Z"));
    writeRun("2026-12-25T11-00-00-000Z", "progress.json", {
      runId: "r",
      brief: "Night sea",
      phase: "painting",
      iteration: 2,
      maxIterations: 4,
      scores: [6],
      changed: [],
      spentUsd: 0.01,
    });
    writeRun("2026-12-25T09-00-00-000Z", "progress.json", {
      runId: "b",
      brief: "Fog",
      phase: "error",
      iteration: 1,
      maxIterations: 4,
      scores: [],
      changed: [],
    });
    const zero = { inputTokens: 0, outputTokens: 0, imageTokens: 0 };
    writeRun("2026-12-01T00-00-00-000Z", "session.json", {
      brief: "Old",
      observation: "B",
      status: "done",
      plannerAttempts: 0,
      iterations: [],
      usage: { planner: zero, painter: zero, critic: zero },
    });
    mkdirSync(join(runs, "empty"));
    writeFileSync(join(runs, "secret.json"), "{}");
    return runs;
  }

  it("lists every run with a record, and leaves what a run did not keep as null", async () => {
    const runs = await runsDir();
    const list = await listRuns(runs);
    expect(list.map((r) => r.name).sort()).toEqual([
      "2026-12-01T00-00-00-000Z",
      "2026-12-25T09-00-00-000Z",
      "2026-12-25T10-00-00-000Z",
      "2026-12-25T11-00-00-000Z",
    ]);
    const byName = (name: string) => list.find((r) => r.name === name);
    expect(byName("2026-12-25T10-00-00-000Z")).toMatchObject({
      brief: "A quiet mountain lake at dawn",
      state: "done",
      running: false,
      iterations: 2,
      finalScore: 8,
      models: { planner: "scripted", painter: "scripted", critic: "scripted" },
      spentUsd: 0,
      image: "iter-02.png",
    });
    expect(byName("2026-12-25T11-00-00-000Z")).toMatchObject({
      brief: "Night sea",
      state: "painting",
      running: true,
      iterations: 1,
      finalScore: null,
      models: null,
      spentUsd: 0.01,
    });
    expect(byName("2026-12-25T09-00-00-000Z")).toMatchObject({ state: "error", image: null });
    expect(byName("2026-12-01T00-00-00-000Z")).toMatchObject({
      state: "done",
      models: null,
      spentUsd: null,
      finalScore: null,
    });
  });

  it("serves a run's summary, record and files by folder name, and nothing else", async () => {
    const runs = await runsDir();
    const s = await startWatchServer({ runsDir: runs, port: 0, cacheDir: tempDir() });
    servers.push(s);
    const get = (path: string) => fetch(new URL(path, s.url));

    const list = (await (await get("/api/runs")).json()) as { runs: RunSummary[] };
    expect(list.runs).toHaveLength(4);
    const done = (await (await get("/api/runs/2026-12-25T10-00-00-000Z")).json()) as RunDetail;
    expect(done.record?.status).toBe("done");
    expect(done.progress?.phase).toBe("done");
    expect(done.files).toContain("iter-01.png");
    expect(done.files).not.toContain("session.json");
    const png = await get("/runs/2026-12-25T10-00-00-000Z/iter-02.png");
    expect(png.headers.get("content-type")).toBe("image/png");
    const live = (await (await get("/api/runs/2026-12-25T11-00-00-000Z")).json()) as RunDetail;
    expect(live.record).toBeNull();

    for (const path of [
      "/api/runs/missing",
      "/api/runs/..",
      "/api/runs/%2E%2E",
      "/api/runs/..%2Fpackage.json",
      "/api/runs/secret.json",
      "/runs/2026-12-25T10-00-00-000Z/session.json",
      "/runs/2026-12-25T10-00-00-000Z/cassette.json",
      "/runs/2026-12-25T10-00-00-000Z/iter-01.png/x",
      "/runs/..%2F2026-12-25T10-00-00-000Z/iter-01.png",
      "/runs/%2E%2E/package.json",
      "/runs/empty/progress.json",
    ]) {
      expect((await get(path)).status, path).toBe(404);
    }
  });

  it("finds a run only by an exact folder name", async () => {
    const runs = await runsDir();
    const name = "2026-12-25T10-00-00-000Z";
    expect(findRun(runs, name)).toBe(join(runs, name));
    for (const name of ["", ".", "..", "../x", "secret.json", "2026-12-25T10-00-00-000Z/"]) {
      expect(findRun(runs, name), name).toBeUndefined();
    }
    expect(findRun(join(runs, "missing"), "x")).toBeUndefined();
    await expect(runDetail(runs, "missing")).rejects.toThrow(/no run/);
  });
});

describe("the pages of gaka serve", () => {
  it("serves the history and atelier pages with a browser-only bundle", async () => {
    const s = await startWatchServer({ runsDir: tempDir(), port: 0, cacheDir: tempDir() });
    servers.push(s);
    const page = await fetch(new URL("/app/", s.url));
    expect(page.headers.get("content-type")).toContain("text/html");
    const html = await page.text();
    expect(html).toContain('<div id="app">');
    expect(html).toContain("prefers-reduced-motion");
    const js = await (await fetch(new URL("/app/main.js", s.url))).text();
    expect(js).not.toMatch(/from"node:|require\(/);
    expect(js).toContain("/api/runs");
    const bare = await fetch(new URL("/app", s.url), { redirect: "manual" });
    expect(bare.status).toBe(308);
    expect(bare.headers.get("location")).toBe("/app/");
  });

  it("takes a note for a running run by its name, and only for a running one", async () => {
    const runs = tempDir();
    const progress = (phase: string) => ({
      runId: "r1",
      brief: "x",
      phase,
      iteration: 1,
      maxIterations: 3,
      scores: [5],
      changed: [],
    });
    for (const [name, phase] of [
      ["live", "painting"],
      ["over", "done"],
    ] as const) {
      mkdirSync(join(runs, name));
      writeFileSync(join(runs, name, "progress.json"), JSON.stringify(progress(phase)));
    }
    const s = await startWatchServer({ runsDir: runs, port: 0, cacheDir: tempDir() });
    servers.push(s);
    const post = (name: string, body: unknown, origin?: string) =>
      fetch(new URL(`/api/runs/${name}/notes`, s.url), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(origin !== undefined ? { origin } : {}),
        },
        body: JSON.stringify(body),
      });
    expect((await post("live", { text: "Darker sky" }, s.url.replace(/\/$/, ""))).status).toBe(201);
    expect((await post("live", { base: 1, run: "r1" })).status).toBe(201);
    expect((await post("live", { base: 1, run: "other" })).status).toBe(409);
    expect((await post("over", { text: "late" })).status).toBe(409);
    expect((await post("missing", { text: "x" })).status).toBe(409);
    expect((await post("live", { text: "x" }, "https://evil.example")).status).toBe(403);
    expect(noteInbox(join(runs, "live"))().map((n) => n.text ?? `base ${n.base}`)).toEqual([
      "Darker sky",
      "base 1",
    ]);
    expect(noteInbox(join(runs, "over"))()).toEqual([]);
  });
});

describe("runs whose files are odd", () => {
  const zero = { inputTokens: 0, outputTokens: 0, imageTokens: 0 };
  const usage = { planner: zero, painter: zero, critic: zero };
  const progress = (phase: string, extra: Record<string, unknown> = {}) => ({
    runId: "r",
    brief: "New brief",
    phase,
    iteration: 1,
    maxIterations: 3,
    scores: [6],
    changed: [],
    ...extra,
  });
  const iteration = (index: number) => ({ index, critique: { score: 7 } });

  function runs(files: Record<string, Record<string, unknown>>): string {
    const dir = tempDir();
    for (const [path, value] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), JSON.stringify(value));
    }
    return dir;
  }
  const one = async (dir: string, name: string) => (await runDetail(dir, name)).summary;

  it("takes the spend of an old record from its limits when it kept no models", async () => {
    const dir = runs({
      "old/session.json": {
        brief: "Old",
        status: "budget",
        iterations: [iteration(1)],
        usage,
        limits: { budgetUsd: 1, spentUsd: 0.404824 },
      },
    });
    expect(await one(dir, "old")).toMatchObject({ spentUsd: 0.404824, budgetUsd: 1, models: null });
  });

  it("still counts a run as going while a person picks the finished version", async () => {
    const dir = runs({
      "asking/session.json": { brief: "B", status: "max_iterations", iterations: [], usage },
      "asking/progress.json": progress("choosing_final", { scores: [6, 5] }),
    });
    expect(await one(dir, "asking")).toMatchObject({
      state: "choosing_final",
      running: true,
      finalScore: null,
      iterations: 2,
    });
  });

  it("has no image for a finished branch whose starting point was picked", async () => {
    const dir = runs({
      "branch/session.json": {
        brief: "B",
        status: "max_iterations",
        iterations: [iteration(1)],
        finalIteration: 0,
        usage,
      },
    });
    writeFileSync(join(dir, "branch", "iter-01.png"), "png");
    expect((await one(dir, "branch")).image).toBeNull();
  });

  it("ignores a session.json left in the folder by an earlier run while a new one paints", async () => {
    const dir = runs({
      "again/session.json": {
        brief: "Earlier brief",
        status: "done",
        iterations: [iteration(1)],
        usage,
        limits: { budgetUsd: 9, spentUsd: 1 },
        parent: { run: "runs/x", iteration: 1 },
      },
      "again/progress.json": progress("painting", { budgetUsd: 2 }),
    });
    const run = await runDetail(dir, "again");
    expect(run.record).toBeNull();
    expect(run.summary).toMatchObject({
      brief: "New brief",
      state: "painting",
      budgetUsd: 2,
      parent: null,
    });
  });

  it("shows a run whose files are broken as one with no record, and keeps serving", async () => {
    const dir = runs({
      "broken/progress.json": {},
      "fine/progress.json": progress("painting"),
    });
    mkdirSync(join(dir, "half"));
    writeFileSync(join(dir, "half", "session.json"), "{");
    const list = await listRuns(dir);
    expect(list.map((r) => r.name).sort()).toEqual(["broken", "fine", "half"]);
    expect(list.find((r) => r.name === "broken")).toMatchObject({ state: null, brief: null });
    const s = await startWatchServer({ runsDir: dir, port: 0, cacheDir: tempDir() });
    servers.push(s);
    const port = new URL(s.url).port;
    expect((await fetch(new URL("/api/runs", s.url))).status).toBe(200);
    expect(await getWithHost(`http://127.0.0.1:${port}//`, `127.0.0.1:${port}`)).toBe(400);
    expect(await getWithHost(`http://127.0.0.1:${port}//`, "evil.example")).toBe(403);
    expect((await fetch(new URL("/api/runs/broken", s.url))).status).toBe(200);
  });

  it("shows a run whose process is gone as interrupted, not as going", async () => {
    // A pid that no process has: the highest one Linux allows is far below this.
    const dir = runs({ "stopped/progress.json": progress("critiquing", { pid: 2 ** 30 }) });
    expect(await one(dir, "stopped")).toMatchObject({ state: "interrupted", running: false });
    const alive = runs({ "alive/progress.json": progress("critiquing", { pid: process.pid }) });
    expect(await one(alive, "alive")).toMatchObject({ state: "critiquing", running: true });
  });

  it("counts old progress without a pid as stopped once it has not changed for an hour", async () => {
    const dir = runs({ "old/progress.json": progress("painting") });
    const file = join(dir, "old", "progress.json");
    const p = JSON.parse(readFileSync(file, "utf8"));
    const mtime = statSync(file).mtimeMs;
    expect(isAbandoned(p, file, mtime + STALE_PROGRESS_MS - 1)).toBe(false);
    expect(isAbandoned(p, file, mtime + STALE_PROGRESS_MS + 1)).toBe(true);
    const hourAgo = new Date(Date.now() - STALE_PROGRESS_MS - 60_000);
    utimesSync(file, hourAgo, hourAgo);
    expect(await one(dir, "old")).toMatchObject({ state: "interrupted", running: false });
  });

  it("answers an error it did not expect with 500 and goes on", async () => {
    const notADir = join(tempDir(), "runs-file");
    writeFileSync(notADir, "");
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const s = await startWatchServer({ runsDir: notADir, port: 0, cacheDir: tempDir() });
    servers.push(s);
    expect((await fetch(new URL("/api/runs", s.url))).status).toBe(500);
    expect((await fetch(new URL("/app/", s.url))).status).toBe(200);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("starting runs from the pages", () => {
  it("offers the models with no key values, and refuses a start without a budget or from elsewhere", async () => {
    const runs = tempDir();
    const s = await startWatchServer({
      runsDir: runs,
      port: 0,
      paint: true,
      env: { ANTHROPIC_API_KEY: "sk-secret-value" },
      cacheDir: tempDir(),
    });
    servers.push(s);
    const setup = await fetch(new URL("/api/paint/setup", s.url));
    const text = await setup.text();
    expect(text).not.toContain("sk-secret-value");
    const info = JSON.parse(text);
    const byId = (id: string) => info.profiles.find((p: { id: string }) => p.id === id);
    expect(byId("claude-haiku-5-5")).not.toHaveProperty("missing");
    expect(byId("gemini-4-carbon").missing).toBe("GEMINI_API_KEY");
    expect(byId("claude-haiku-5-5-workflow")).toMatchObject({ workflow: true, pricing: null });
    expect(byId("scripted")).toBeUndefined();
    const start = (body: unknown, origin?: string) =>
      fetch(new URL("/api/paint", s.url), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(origin !== undefined ? { origin } : {}),
        },
        body: JSON.stringify(body),
      });
    const billed = { brief: "A lake", painter: "claude-haiku-5-5", critic: "claude-haiku-5-5" };
    const refused = await start(billed);
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toContain("予算の上限");
    expect((await start({ ...billed, budgetUsd: 0.1 }, "https://evil.example")).status).toBe(403);
    expect(await (await fetch(new URL("/api/paint", s.url))).json()).toEqual({ active: null });
    expect(readdirSync(runs)).toEqual([]);
  });

  it("is not offered by gaka watch", async () => {
    const s = await startWatchServer({ runsDir: tempDir(), port: 0, cacheDir: tempDir() });
    servers.push(s);
    const setup = await fetch(new URL("/api/paint/setup", s.url));
    expect(setup.status).toBe(404);
    expect((await setup.json()).error).toContain("pnpm gaka serve");
    // The atelier asks whether a run started from the pages waits for an answer: none does.
    expect(await (await fetch(new URL("/api/paint", s.url))).json()).toEqual({ active: null });
    const start = await fetch(new URL("/api/paint", s.url), { method: "POST" });
    expect(start.status).toBe(405);
  });
});
