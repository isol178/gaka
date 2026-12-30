// Made-up finished runs, for measuring gaka serve and the pages with many of them.
import { linkSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderPainting } from "@gaka/renderer/node";
import { drawExample, type Example, loadExamples } from "../packages/harness/src/examples.ts";
import { recordText } from "../packages/harness/src/json.ts";
import { hasScripts } from "../packages/harness/src/script/painting.ts";

const iter = (n: number) => `iter-${String(n).padStart(2, "0")}`;

/**
 * Writes `count` finished runs under dir, made up from config/examples; every `scriptEvery`th has
 * script ops. Runs alike share their files, to save time and disk. `oldRecords` writes the records
 * as before their script lines were put on one line each.
 */
export async function makeRuns(
  dir: string,
  count: number,
  scriptEvery: number,
  oldRecords = false,
): Promise<void> {
  const { examples } = loadExamples();
  const kinds: { brief: string; painting: Example["painting"]; scripts: boolean }[] = [];
  // A run keeps the lines of its scripts, which the examples leave out.
  for (const e of examples) {
    kinds.push({ brief: e.brief, painting: await drawExample(e), scripts: hasScripts(e.painting) });
  }
  const [heavy, light] = [true, false].map((s) =>
    kinds.flatMap((k, i) => (k.scripts === s ? i : [])),
  );
  if (!heavy?.length || !light?.length) {
    throw new Error("config/examples needs one painting with scripts and one without");
  }
  const pngs = kinds.map((k) => renderPainting(k.painting).png);
  const made = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    const scripted = scriptEvery > 0 && i % scriptEvery === 0;
    const pool = scripted ? heavy : light;
    const turn = scripted ? i / scriptEvery : i;
    const kind = pool[turn % pool.length] as number;
    const versions = [2, 3, 5][turn % 3] ?? 2;
    const run = join(dir, `bench-${String(i).padStart(4, "0")}`);
    mkdirSync(run);
    const like = made.get(`${kind}/${versions}`);
    const files = ["session.json", "progress.json"];
    for (let v = 1; v <= versions; v++) files.push(`${iter(v)}.json`, `${iter(v)}.png`);
    if (like !== undefined) {
      for (const f of files) linkSync(join(like, f), join(run, f));
      continue;
    }
    made.set(`${kind}/${versions}`, run);
    const { brief, painting } = kinds[kind] as (typeof kinds)[number];
    const usage = { inputTokens: 6000, outputTokens: 15_000, imageTokens: 1000 };
    const fix = { layer: painting.layers[0]?.id, instruction: "空の上のほうを少し暗くする" };
    const iterations = Array.from({ length: versions }, (_, v) => ({
      index: v + 1,
      painting,
      painterAttempts: 1,
      criticAttempts: 1,
      rejected: [],
      pixelHash: "",
      metrics: {},
      imagesShown: [],
      imagesDropped: [],
      critique: { score: 7, done: false, fixes: [fix, fix, fix] },
    }));
    const role = {
      profile: "bench",
      model: "bench",
      pricing: { inputPerMTok: 4, outputPerMTok: 20 },
    };
    const models = { planner: role, painter: role, critic: role };
    const json = (file: string, value: unknown) =>
      writeFileSync(
        join(run, file),
        oldRecords ? `${JSON.stringify(value, null, 2)}\n` : recordText(value),
      );
    for (const it of iterations) {
      json(`${iter(it.index)}.json`, it);
      writeFileSync(join(run, `${iter(it.index)}.png`), pngs[kind] as Buffer);
    }
    json("session.json", {
      brief,
      observation: "B",
      status: "max_iterations",
      plannerAttempts: 1,
      iterations,
      usage: { planner: usage, painter: usage, critic: usage },
      models,
      finalPainting: painting,
      finalScore: 7,
    });
    json("progress.json", {
      runId: `bench-${kind}-${versions}`,
      brief,
      phase: "max_iterations",
      iteration: versions,
      maxIterations: versions,
      scores: iterations.map(() => 7),
      changed: [],
      lastIterationImage: `${iter(versions)}.png`,
      models,
    });
  }
}
