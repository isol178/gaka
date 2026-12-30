import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrushReplay, type Ctx2D } from "@gaka/renderer";
import { createCanvas, renderPainting } from "@gaka/renderer/node";
import { afterEach, describe, expect, it } from "vitest";
import {
  drawExample,
  drawScripts,
  drawVersions,
  EXAMPLES_DIR,
  ExampleError,
  exampleFromRun,
  exampleReader,
  loadExamples,
  paintCommand,
  parseExample,
  runSession,
  ScriptedAdapter,
  startWatchServer,
  type WatchServer,
  writeExample,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const dirs: string[] = [];
const servers: WatchServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "gaka-examples-"));
  dirs.push(d);
  return d;
};

async function finishedRun(priced = true): Promise<string> {
  const out = join(tempDir(), "2026-12-29T05-00-00-000Z");
  const c = cassette("landscape-planned");
  const p = profile(priced ? "scripted-priced" : "scripted");
  await runSession({
    brief: "A quiet mountain lake at dawn",
    canvas: CANVAS,
    planner: new ScriptedAdapter(p, c.planner ?? []),
    painter: new ScriptedAdapter(p, c.painter),
    critic: new ScriptedAdapter(p, c.critic),
    maxIterations: 3,
    maxRetries: 2,
    observation: "B",
    imageTokenBudget: 4000,
    outDir: out,
  });
  return out;
}

const meta = { id: "lake", title: "夜明けの湖", category: "landscape" };

describe("examples from runs", () => {
  it("takes the brief, the finished painting, the models and the cost a run recorded", async () => {
    const run = await finishedRun();
    const record = JSON.parse(readFileSync(join(run, "session.json"), "utf8"));
    const e = exampleFromRun(run, meta);
    expect(e).toMatchObject({
      id: "lake",
      brief: "A quiet mountain lake at dawn",
      canvas: { width: CANVAS.width, height: CANVAS.height },
      models: { planner: "scripted-priced", painter: "scripted-priced", critic: "scripted-priced" },
      iterations: record.iterations.length,
      paintedOn: "2026-12-29",
    });
    expect(e.painting).toEqual(record.finalPainting);
    expect(e.costUsd).toBeGreaterThan(0);

    const dir = tempDir();
    writeExample(e, dir);
    expect(loadExamples(dir)).toEqual({ examples: [e], errors: [] });
  });

  it("takes the painting of the version asked for, with the cost of the whole run", async () => {
    const run = await finishedRun();
    const record = JSON.parse(readFileSync(join(run, "session.json"), "utf8"));
    const first = record.iterations[0].painting;
    expect(first).not.toEqual(record.finalPainting);
    const e = exampleFromRun(run, { ...meta, version: 1 });
    expect(e.painting).toEqual(first);
    const { painting: _, ...rest } = exampleFromRun(run, meta);
    expect(e).toMatchObject(rest);
    expect(e).not.toHaveProperty("version");
    expect(() => exampleFromRun(run, { ...meta, version: 9 })).toThrow(/反復 9/);
    expect(() => exampleFromRun(run, { ...meta, version: 0 })).toThrow(/分岐元/);
  });

  it("leaves out the lines of scripts, and computes the same ones again to draw", async () => {
    const run = await finishedRun();
    const file = join(run, "session.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    const code = ["return [{ points: [[0.1, 0.1, 0.01], [Math.random(), 0.5, 0.01]] }];"];
    record.finalPainting.layers[0].ops.push({ op: "script", palette: ["#224466"], code });
    const drawn = await drawScripts(record.finalPainting);
    if (!drawn.ok) throw new Error(drawn.errors.join("; "));
    writeFileSync(file, JSON.stringify({ ...record, finalPainting: drawn.value }));

    const e = exampleFromRun(run, meta);
    expect(JSON.stringify(e)).not.toContain('"drawn"');
    expect(await drawExample(e)).toEqual(drawn.value);
    await expect(drawExample({ ...e, drawnSha256: "0".repeat(64) })).rejects.toThrow(/違います/);
    expect(() => parseExample({ ...e, drawnSha256: undefined }, "lake")).toThrow(/drawnSha256/);
    expect(() => parseExample({ ...e, painting: drawn.value }, "lake")).toThrow(/drawn は/);
  });

  it("keeps the versions before the finished one when asked, without the lines of their scripts", async () => {
    const run = await finishedRun();
    const record = JSON.parse(readFileSync(join(run, "session.json"), "utf8"));
    expect(exampleFromRun(run, meta)).not.toHaveProperty("earlier");
    const e = exampleFromRun(run, { ...meta, earlier: true });
    const paintings = record.iterations.map((it: { painting: unknown }) => it.painting);
    expect(paintings.length).toBeGreaterThan(1);
    expect(e.earlier?.map((v) => v.painting)).toEqual(paintings.slice(0, -1));
    expect(await drawVersions(e)).toEqual(paintings);
    // The first version has none before it.
    const first = exampleFromRun(run, { ...meta, version: 1, earlier: true });
    expect(first).not.toHaveProperty("earlier");

    const file = join(run, "iter-01.json");
    const it = JSON.parse(readFileSync(file, "utf8"));
    const code = ["return [{ points: [[0.1, 0.1, 0.01], [Math.random(), 0.5, 0.01]] }];"];
    it.painting.layers[0].ops.push({ op: "script", palette: ["#224466"], code });
    const drawn = await drawScripts(it.painting);
    if (!drawn.ok) throw new Error(drawn.errors.join("; "));
    writeFileSync(file, JSON.stringify({ ...it, painting: drawn.value }));
    const scripted = exampleFromRun(run, { ...meta, earlier: true });
    expect(JSON.stringify(scripted)).not.toContain('"drawn"');
    expect((await drawVersions(scripted))[0]).toEqual(drawn.value);
    const [one] = scripted.earlier ?? [];
    expect(() => parseExample({ ...e, earlier: [{ painting: one?.painting }] }, "lake")).toThrow(
      /drawnSha256/,
    );
    expect(() => parseExample({ ...e, earlier: [] }, "lake")).toThrow(/earlier/);
  });

  it("refuses a run with no finished painting, or none of the prices behind a cost", async () => {
    expect(() => exampleFromRun(tempDir(), meta)).toThrow(/session\.json/);
    const run = await finishedRun();
    const record = JSON.parse(readFileSync(join(run, "session.json"), "utf8"));
    writeFileSync(join(run, "session.json"), JSON.stringify({ ...record, models: undefined }));
    expect(() => exampleFromRun(run, meta)).toThrow(/単価/);
    writeFileSync(
      join(run, "session.json"),
      JSON.stringify({ ...record, finalPainting: undefined }),
    );
    expect(() => exampleFromRun(run, meta)).toThrow(/完成した絵/);
    const another = await finishedRun();
    expect(() => exampleFromRun(another, { ...meta, category: "sky" })).toThrow(ExampleError);
  });

  it("keeps which Gaka painted it, when the run recorded it", async () => {
    const run = await finishedRun();
    expect(exampleFromRun(run, meta)).not.toHaveProperty("gaka");
    const file = join(run, "session.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    const gaka = { version: "0.1.0", commit: "a".repeat(40) };
    writeFileSync(file, JSON.stringify({ ...record, gaka }));
    const e = exampleFromRun(run, meta);
    expect(e.gaka).toEqual(gaka);
    expect(() => parseExample({ ...e, gaka: { commit: "abc" } }, "lake")).toThrow(/gaka/);
  });

  it("says the cost is unknown, not zero, for a run painted through a workflow", async () => {
    const run = await finishedRun();
    const file = join(run, "session.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    record.models.painter.unmetered = true;
    writeFileSync(file, JSON.stringify(record));
    const e = exampleFromRun(run, meta);
    expect(e.unmetered).toBe(true);
    expect(e).not.toHaveProperty("costUsd");
    expect(() => parseExample({ ...e, costUsd: 0 }, "lake")).toThrow(/costUsd/);
    expect(() => parseExample({ ...e, unmetered: undefined }, "lake")).toThrow(/costUsd/);
  });

  it("lists the files it cannot read, with why, and keeps the rest", async () => {
    const dir = tempDir();
    const e = exampleFromRun(await finishedRun(), meta);
    writeExample(e, dir);
    writeFileSync(join(dir, "broken.json"), "{");
    writeFileSync(join(dir, "Bad_Name.json"), JSON.stringify({ ...e, id: "Bad_Name" }));
    writeFileSync(
      join(dir, "wrong-size.json"),
      JSON.stringify({ ...e, id: "wrong-size", canvas: { width: 1, height: 1 } }),
    );
    const { examples, errors } = loadExamples(dir);
    expect(examples.map((x) => x.id)).toEqual(["lake"]);
    expect(errors.map((x) => x.file)).toEqual(["Bad_Name.json", "broken.json", "wrong-size.json"]);
    expect(() => parseExample({ ...e, painting: { version: "0.1" } }, "lake")).toThrow(/DSL/);
  });

  it("gives a command to paint the brief, quoted for the shell", () => {
    const models = { painter: "claude-haiku-5-5", critic: "claude-haiku-5-5" };
    expect(paintCommand("It's a lake", { width: 1024, height: 768 }, models)).toBe(
      "pnpm gaka paint --brief 'It'\\''s a lake' --width 1024 --height 768 --no-planner " +
        "--painter claude-haiku-5-5 --critic claude-haiku-5-5",
    );
  });
});

describe("the examples in config/examples", () => {
  const { examples, errors } = loadExamples(EXAMPLES_DIR);

  it("all pass the DSL check", () => {
    expect(errors).toEqual([]);
    expect(examples.length).toBeGreaterThan(0);
  });

  // They are large: all of them take 13 to 24 seconds in CI. So only `pnpm test:examples` draws them.
  it.runIf(process.env.GAKA_DRAW_EXAMPLES === "1").each(examples.map((e) => [e.id, e] as const))(
    "%s can be drawn, and its replay ends on the same picture",
    async (_id, e) => {
      const p = await drawExample(e);
      const { png, rgba } = renderPainting(p);
      expect(png.length).toBeGreaterThan(0);
      const { width, height } = p.canvas;
      const ctx = createCanvas(width, height).getContext("2d");
      const ids = p.layers.map((l) => l.id);
      const brush = new BrushReplay(ctx as unknown as Ctx2D, p, ids);
      while (brush.next() !== undefined);
      expect(
        Buffer.compare(Buffer.from(ctx.getImageData(0, 0, width, height).data), Buffer.from(rgba)),
      ).toBe(0);
    },
    60_000,
  );
});

describe("exampleReader", () => {
  it("reads the folder again only once a file in it changed", async () => {
    const dir = tempDir();
    const example = exampleFromRun(await finishedRun(), meta);
    writeExample(example, dir);
    const read = exampleReader(dir);
    const first = read();
    expect(first.examples.map((e) => e.id)).toEqual(["lake"]);
    expect(read()).toBe(first);
    writeExample({ ...example, title: "別の題" }, dir);
    const second = read();
    expect(second.examples[0]?.title).toBe("別の題");
    expect(second.hashes.get("lake")).not.toBe(first.hashes.get("lake"));
    rmSync(join(dir, "lake.json"));
    expect(read().examples).toEqual([]);
    expect(exampleReader(join(dir, "missing"))().examples).toEqual([]);
  });
});

describe("examples in gaka serve", () => {
  it("lists them without their paintings, and draws each one", async () => {
    const dir = tempDir();
    writeExample(exampleFromRun(await finishedRun(), meta), dir);
    const runs = tempDir();
    mkdirSync(join(runs, "x"));
    const s = await startWatchServer({
      runsDir: runs,
      port: 0,
      examplesDir: dir,
      cacheDir: tempDir(),
    });
    servers.push(s);
    const list = await (await fetch(new URL("/api/examples", s.url))).json();
    expect(list.examples).toHaveLength(1);
    expect(list.examples[0].painting).toBeUndefined();
    const image = await fetch(new URL("/api/examples/lake/image", s.url));
    expect(image.headers.get("content-type")).toBe("image/png");
    const again = await fetch(new URL("/api/examples/lake/image", s.url));
    expect(await again.arrayBuffer()).toEqual(await image.arrayBuffer());
    expect((await fetch(new URL("/api/examples/none/image", s.url))).status).toBe(404);
  });
});
