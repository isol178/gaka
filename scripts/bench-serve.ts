// Usage: pnpm bench:serve [--runs 200] [--script-every 10] [--old-records]   (no model calls; writes only to a temp folder)
// Measures how quickly gaka serve answers: the history, the pictures it shows, the worked examples,
// and how long another request waits meanwhile (docs/plans/web-ui-refresh.md). The runs are made up
// from config/examples; every tenth has script ops, whose lines can make the painting megabytes.
import { type ChildProcess, fork } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { renderPainting } from "@gaka/renderer/node";
import { drawExample, type Example, loadExamples } from "../packages/harness/src/examples.ts";
import { type RunSummary, startWatchServer } from "../packages/harness/src/index.ts";
import { recordText } from "../packages/harness/src/json.ts";
import { hasScripts } from "../packages/harness/src/script/painting.ts";

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "200" },
    "script-every": { type: "string", default: "10" },
    // Writes the records as before their script lines were put on one line each.
    "old-records": { type: "boolean", default: false },
    // Set on the process that serves, so that it and the client do not share a thread.
    serve: { type: "string" },
  },
});

const iter = (n: number) => `iter-${String(n).padStart(2, "0")}`;

/** Writes `count` finished runs under dir. Runs alike share their files, to save time and disk. */
async function makeRuns(dir: string, count: number, scriptEvery: number): Promise<void> {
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
        values["old-records"] ? `${JSON.stringify(value, null, 2)}\n` : recordText(value),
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

interface Answer {
  ms: number;
  bytes: number;
  etag: string | null;
  status: number;
  body: ArrayBuffer;
}

async function measure(count: number, scriptEvery: number): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "gaka-bench-"));
  const runs = join(root, "runs");
  mkdirSync(runs);
  await makeRuns(runs, count, scriptEvery);
  let child: ChildProcess | undefined;
  let url = "";
  const start = async () => {
    const c = fork(fileURLToPath(import.meta.url), ["--serve", root]);
    child = c;
    url = await new Promise<string>((resolve, reject) => {
      c.once("message", (m) => resolve(String(m)));
      c.once("exit", (code) => reject(new Error(`the server ended with ${code}`)));
    });
  };
  const stop = async () => {
    const c = child;
    if (c === undefined) return;
    if (c.connected) c.disconnect();
    await new Promise((r) => (c.exitCode === null ? c.once("exit", r) : r(undefined)));
  };
  try {
    await start();
    const get = async (path: string, etag?: string | null): Promise<Answer> => {
      const from = performance.now();
      const headers = etag ? { "if-none-match": etag } : {};
      const ask = () => fetch(new URL(path, url), { headers });
      // A server that was busy for seconds closes connections that were kept open meanwhile. Like a
      // browser, ask once more; the time counts from the first try.
      const res = await ask().catch(ask);
      const body = await res.arrayBuffer();
      if (res.status >= 400) throw new Error(`${path}: ${res.status}`);
      const ms = performance.now() - from;
      return {
        ms,
        bytes: body.byteLength,
        etag: res.headers.get("etag"),
        status: res.status,
        body,
      };
    };
    const median = async (path: string) => {
      const ms: number[] = [];
      for (let i = 0; i < 3; i++) ms.push((await get(path)).ms);
      return ms.sort((a, b) => a - b)[1] ?? 0;
    };
    /** Runs `work` while small requests go on, and gives the longest any of them waited. */
    const watched = async <T>(work: () => Promise<T>) => {
      let going = true;
      let longest = 0;
      const small = (async () => {
        while (going) {
          longest = Math.max(longest, (await get("/app/")).ms);
          await new Promise((r) => setTimeout(r, 5));
        }
      })();
      const from = performance.now();
      const value = await work();
      const ms = performance.now() - from;
      going = false;
      await small;
      return { value, ms, longest };
    };
    const rows: [string, string][] = [];
    const add = (what: string, value: string) => rows.push([what, value]);
    const ms = (n: number) => (n < 10 ? `${n.toFixed(1)} ms` : `${Math.round(n)} ms`);
    const size = (n: number) =>
      n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
    /** Asks for pictures at once, twice: as on a first visit, and as a browser that kept them. */
    const pictures = async (what: string, paths: string[]) => {
      const first = await watched(() => Promise.all(paths.map((p) => get(p))));
      const bytes = first.value.reduce((n, a) => n + a.bytes, 0);
      const etags = first.value.map((a) => a.etag);
      const again = await watched(() => Promise.all(paths.map((p, i) => get(p, etags[i]))));
      const sent = again.value.reduce((n, a) => n + a.bytes, 0);
      const top = Math.max(...first.value.map((a) => a.bytes));
      add(`${what}: 容量の合計（最大の1枚）`, `${size(bytes)}（${size(top)}）`);
      add(`${what}: 初回にすべて届くまで`, ms(first.ms));
      add(`${what}: 初回に、別のリクエストが待つ最大`, ms(first.longest));
      add(`${what}: 2回目にすべて届くまで（送った容量）`, `${ms(again.ms)}（${size(sent)}）`);
    };

    /** Opens the history on a server that has just started. */
    const history = async (what: string) => {
      const both = await watched(() => Promise.all([get("/api/runs"), get("/api/feedback")]));
      add(`${what}: 履歴の2つがそろうまで`, ms(both.ms));
      add(`${what}: その間に、別のリクエストが待つ最大`, ms(both.longest));
    };
    await history("起動した直後（要約の保存なし）");

    // The first list tells which pictures the pages would ask for. A server without small pictures
    // ignores the size and sends the whole one, so the same command measures older code.
    const text = Buffer.from((await get("/api/runs")).body).toString("utf8");
    const list = (JSON.parse(text) as { runs: RunSummary[] }).runs;
    const { examples } = loadExamples();
    await pictures(
      `作例のページ（${examples.length} 枚）`,
      examples.map((e) => `/api/examples/${e.id}/image?size=768`),
    );
    await pictures(
      "履歴の最初の 16 件",
      list.slice(0, 16).map((r) => `/runs/${r.name}/${r.image}?size=384`),
    );
    const details = list.slice(0, 16).map((r) => `/api/runs/${r.name}`);
    let largest = { path: "", bytes: 0, ms: 0 };
    for (const path of details) {
      const { bytes, ms } = await get(path);
      if (bytes > largest.bytes) largest = { path, bytes, ms };
    }
    add(
      "アトリエで開く実行の詳細（いちばん大きいもの）",
      `${ms(await median(largest.path))}（${size(largest.bytes)}）`,
    );
    add("いちばん大きい詳細: 初めて開いたとき", ms(largest.ms));
    add("/api/runs", ms(await median("/api/runs")));
    add("/api/feedback", ms(await median("/api/feedback")));
    const open = await watched(async () => {
      for (let i = 0; i < 3; i++) {
        await get("/api/runs");
        await new Promise((r) => setTimeout(r, 1000));
      }
    });
    add("履歴を開いている間に、別のリクエストが待つ最大", ms(open.longest));

    await stop();
    await start();
    await history("起動し直した直後（要約の保存あり）");

    const mix = scriptEvery > 0 ? `${scriptEvery} 件に1件は script の絵` : "script の絵なし";
    console.log(`実行 ${count} 件（${mix}）、${cpus().length} コア、Node ${process.version}\n`);
    console.log("| 項目 | 値 |\n|---|---|");
    for (const [what, value] of rows) console.log(`| ${what} | ${value} |`);
  } finally {
    await stop();
    rmSync(root, { recursive: true, force: true });
  }
}

if (values.serve !== undefined) {
  const root = values.serve;
  const s = await startWatchServer({
    runsDir: join(root, "runs"),
    port: 0,
    cacheDir: join(root, "cache"),
  });
  process.send?.(s.url);
  process.once("disconnect", () => void s.close().then(() => process.exit(0)));
} else {
  await measure(Number(values.runs), Number(values["script-every"]));
}
