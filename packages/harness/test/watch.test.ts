import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildWatchScript,
  newestRun,
  progressWriter,
  runSession,
  ScriptedAdapter,
  startWatchServer,
  type WatchServer,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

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

describe("watch page script", () => {
  it("bundles for the browser with no Node imports", async () => {
    const js = await buildWatchScript();
    expect(js.length).toBeGreaterThan(1000);
    expect(js).not.toMatch(/from"node:|require\(/);
    expect(js).toContain("progress.json");
  });
});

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
});

describe("startWatchServer", () => {
  it("serves the page and the run's progress files, and nothing else", async () => {
    const runDir = tempDir();
    await paintInto(runDir);
    writeFileSync(join(runDir, "cassette.json"), "{}");
    const watch = await startWatchServer({ runDir, runsDir: tempDir(), port: 0 });
    servers.push(watch);
    const get = (path: string) => fetch(new URL(path, watch.url));

    expect(watch.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    const page = await get("/");
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toContain('src="./main.js"');
    expect((await get("/main.js")).status).toBe(200);

    const progress = await (await get("/run/progress.json")).json();
    expect(progress).toMatchObject({ phase: "done", scores: [6, 8] });
    const latest = await (await get("/run/latest.json")).json();
    expect(latest).toMatchObject({ iteration: 2, changed: ["mountains"] });
    const png = await get("/run/iter-01.png");
    expect(png.headers.get("content-type")).toBe("image/png");

    for (const path of ["/run/cassette.json", "/run/session.json", "/run/../x", "/package.json"]) {
      expect((await get(path)).status, path).toBe(404);
    }
    expect((await fetch(new URL("/", watch.url), { method: "POST" })).status).toBe(405);
  });

  it("follows the newest run when no run directory is given", async () => {
    const runs = tempDir();
    const watch = await startWatchServer({ runsDir: runs, port: 0 });
    servers.push(watch);
    expect((await fetch(new URL("/run/progress.json", watch.url))).status).toBe(404);
    await paintInto(join(runs, "2026-12-13T00-00-00-000Z"));
    expect((await fetch(new URL("/run/progress.json", watch.url))).status).toBe(200);
  });
});
