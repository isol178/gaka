import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadProfiles,
  MODEL_PROFILES_DIR,
  REPO_ROOT,
  type RunDetail,
  type RunSummary,
  Runs,
  type ScriptedTurn,
} from "../src/index.ts";
import { KeptFiles } from "../src/serve/kept-files.ts";

export const profiles = loadProfiles(MODEL_PROFILES_DIR);

export function profile(id: string) {
  const p = profiles.get(id);
  if (!p) throw new Error(`missing profile ${id}`);
  return p;
}

export function cassette(name: string): {
  planner?: ScriptedTurn[];
  painter: ScriptedTurn[];
  critic: ScriptedTurn[];
} {
  return JSON.parse(readFileSync(join(REPO_ROOT, "evals/cassettes", `${name}.json`), "utf8"));
}

export const CANVAS = { width: 256, height: 192, seed: 42 };

/** Reads runs as a server that has just started does. */
async function withRuns<T>(runsDir: string, read: (runs: Runs) => Promise<T>): Promise<T> {
  const cacheDir = mkdtempSync(join(tmpdir(), "gaka-kept-"));
  const kept = new KeptFiles(cacheDir);
  try {
    return await read(new Runs(runsDir, kept));
  } finally {
    kept.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

export const listRuns = (runsDir: string): Promise<RunSummary[]> =>
  withRuns(runsDir, (runs) => runs.list());

export const runDetail = (runsDir: string, name: string): Promise<RunDetail> =>
  withRuns(runsDir, async (runs) => {
    const detail = await runs.detail(name);
    if (detail === undefined) throw new Error(`no run ${name}`);
    return JSON.parse(detail) as RunDetail;
  });
