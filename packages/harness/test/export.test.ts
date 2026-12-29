import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Painting } from "@gaka/dsl";
import { afterEach, describe, expect, it } from "vitest";
import {
  ExportError,
  exportableVersions,
  exportFileName,
  exportImage,
  exportSize,
  loadVersion,
  MAX_LONG_SIDE,
  REPO_ROOT,
  startWatchServer,
  svgLosses,
  versionsIn,
  type WatchServer,
} from "../src/index.ts";
import { exportArgs, runExport } from "../src/serve/export-route.ts";

const fixture = (name: string): Painting =>
  JSON.parse(
    readFileSync(join(REPO_ROOT, "packages/dsl/test/fixtures/valid", `${name}.json`), "utf8"),
  ) as Painting;

const dirs: string[] = [];
const servers: WatchServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** runs/<name> with the given paintings as iterations 1, 2, ... */
function runWith(paintings: Painting[], name = "2026-12-29T00-00-00-000Z"): string {
  const runs = mkdtempSync(join(tmpdir(), "gaka-export-"));
  dirs.push(runs);
  const dir = join(runs, name);
  mkdirSync(dir);
  paintings.forEach((painting, i) => {
    const file = join(dir, `iter-${String(i + 1).padStart(2, "0")}.json`);
    writeFileSync(file, JSON.stringify({ index: i + 1, painting }));
  });
  return dir;
}

describe("exportSize", () => {
  const canvas = { width: 1024, height: 768 };

  it("scales, or keeps the aspect ratio from a width or a height", () => {
    expect(exportSize(canvas, {})).toEqual(canvas);
    expect(exportSize(canvas, { scale: 2 })).toEqual({ width: 2048, height: 1536 });
    expect(exportSize(canvas, { width: 1000 })).toEqual({ width: 1000, height: 750 });
    expect(exportSize(canvas, { height: 300 })).toEqual({ width: 400, height: 300 });
  });

  it("refuses a size past the limit, two sizes at once and sizes that are not whole", () => {
    // 4096px on the long side is allowed; one more is not.
    expect(exportSize(canvas, { scale: 4 })).toEqual({ width: 4096, height: 3072 });
    expect(() => exportSize({ width: 1200, height: 900 }, { scale: 4 })).toThrow(ExportError);
    expect(() => exportSize(canvas, { width: MAX_LONG_SIDE + 1 })).toThrow(/4096/);
    expect(() => exportSize(canvas, { width: 100, height: 100 })).toThrow(/1つだけ/);
    expect(() => exportSize(canvas, { width: 0 })).toThrow(ExportError);
    expect(() => exportSize(canvas, { width: 10.5 })).toThrow(ExportError);
    expect(() => exportSize(canvas, { scale: 3 })).toThrow(/倍率/);
  });
});

describe("exportImage", () => {
  const lake = fixture("lake-ridge");

  it("draws PNG, JPEG and SVG at the size asked for", () => {
    const png = exportImage(lake, { format: "png", scale: 2 });
    expect({ width: png.width, height: png.height }).toEqual({ width: 512, height: 384 });
    expect(png.data.readUInt32BE(16)).toBe(512);
    const jpeg = exportImage(lake, { format: "jpeg", quality: 80 });
    expect([jpeg.data[0], jpeg.data[1]]).toEqual([0xff, 0xd8]);
    const svg = exportImage(fixture("lettered-poster"), { format: "svg" });
    expect(svg.data.toString("utf8")).not.toContain("<text");
    expect(svg.warnings.length).toBeGreaterThan(0);
    expect(png.warnings).toEqual([]);
  });

  it("refuses what it cannot do, with a reason for the person", () => {
    const bottom = lake.layers[0]?.id ?? "";
    const bad: Parameters<typeof exportImage>[1][] = [
      { format: "jpeg", transparent: true },
      { format: "png", transparent: true, omit: ["nope"] },
      { format: "png", omit: [bottom] },
      { format: "png", transparent: true, omit: lake.layers.map((l) => l.id) },
      { format: "png", quality: 80 },
      { format: "jpeg", quality: 101 },
      { format: "gif" as never },
    ];
    for (const req of bad)
      expect(() => exportImage(lake, req), JSON.stringify(req)).toThrow(ExportError);
  });
});

describe("svgLosses", () => {
  it("names noise, soft edges and painted letters, only in the layers kept", () => {
    expect(svgLosses(fixture("lake-ridge"))).toEqual(["粒子（noise）は入りません"]);
    expect(svgLosses(fixture("fruit-on-cloth"))).toContain(
      "輪郭をぼかした部分は、画像として埋め込まれます",
    );
    const poster = fixture("lettered-poster");
    expect(svgLosses(poster)).toContain("中を塗った文字は、画像として埋め込まれます");
    const textLayer = poster.layers.find((l) => l.ops.some((o) => o.op === "text"))?.id ?? "";
    expect(svgLosses(poster, [textLayer])).not.toContain(
      "中を塗った文字は、画像として埋め込まれます",
    );
  });

  it("names see-through script lines, which are painted on a sheet of their own", () => {
    const tree = fixture("bare-tree-script");
    const loss = "半透明の線（script）は、画像として埋め込まれます";
    expect(svgLosses(tree)).toContain(loss);
    expect(svgLosses(tree, ["background"])).not.toContain(loss);
  });

  it("says that an SVG keeps no blend mode, and which ones the painting uses", () => {
    const lamp = fixture("lamplight-blend");
    const losses = svgLosses(lamp);
    expect(losses.some((l) => l.startsWith("合成（") && l.includes("multiply"))).toBe(true);
    const blended = lamp.layers
      .filter((l) =>
        l.ops.some((o) => "blend" in o && o.blend !== undefined && o.blend !== "normal"),
      )
      .map((l) => l.id);
    expect(svgLosses(lamp, blended).some((l) => l.startsWith("合成（"))).toBe(false);
  });
});

describe("loadVersion", () => {
  it("takes the version asked for, else the one picked as finished, else the newest", () => {
    const lake = fixture("lake-ridge");
    const poster = fixture("book-fair-poster");
    const dir = runWith([lake, poster]);
    expect(versionsIn(dir)).toEqual([1, 2]);
    expect(loadVersion(dir).version).toBe(2);
    expect(loadVersion(dir, 1).painting).toEqual(lake);
    writeFileSync(join(dir, "session.json"), JSON.stringify({ finalIteration: 1 }));
    expect(loadVersion(dir).version).toBe(1);
    expect(() => loadVersion(dir, 5)).toThrow(/反復 5/);
  });

  it("leaves out the files an earlier run left in a folder painted in again", () => {
    const lake = fixture("lake-ridge");
    const poster = fixture("book-fair-poster");
    // The earlier run went to 3; the new one has finished 1 and paints 2.
    const dir = runWith([poster, poster, poster]);
    writeFileSync(join(dir, "iter-01.json"), JSON.stringify({ index: 1, painting: lake }));
    writeFileSync(join(dir, "session.json"), JSON.stringify({ finalIteration: 3, iterations: [] }));
    writeFileSync(join(dir, "progress.json"), JSON.stringify({ phase: "painting", scores: [6] }));
    expect(versionsIn(dir)).toEqual([1]);
    expect(loadVersion(dir)).toEqual({ version: 1, painting: lake });
    expect(() => loadVersion(dir, 3)).toThrow(/反復 3/);
    // Once it ended with two: its record says which they are.
    rmSync(join(dir, "progress.json"));
    const its = [1, 2].map((index) => ({ index, painting: lake }));
    writeFileSync(join(dir, "session.json"), JSON.stringify({ iterations: its }));
    expect(versionsIn(dir)).toEqual([1, 2]);
    expect(loadVersion(dir).version).toBe(2);
  });

  it("finds version 0 of a branched run, the earlier run's picture", () => {
    const lake = fixture("lake-ridge");
    const poster = fixture("book-fair-poster");
    const earlier = runWith([lake, poster], "earlier");
    const runs = join(earlier, "..");
    const branch = join(runs, "branch");
    mkdirSync(branch);
    writeFileSync(join(branch, "iter-01.json"), JSON.stringify({ index: 1, painting: lake }));
    // The path as gaka was given it: relative to where it ran, so only the folder name is found.
    const parent = { run: "runs/earlier", iteration: 2 };
    writeFileSync(join(branch, "progress.json"), JSON.stringify({ parent }));
    expect(loadVersion(branch, 0)).toEqual({ version: 0, painting: poster });
    expect(exportableVersions(branch)).toEqual([0, 1]);
    // 0 picked as finished: the record has the picture itself.
    writeFileSync(
      join(branch, "session.json"),
      JSON.stringify({
        finalIteration: 0,
        finalPainting: poster,
        parent: { run: "gone", iteration: 1 },
      }),
    );
    expect(loadVersion(branch)).toEqual({ version: 0, painting: poster });
    writeFileSync(
      join(branch, "session.json"),
      JSON.stringify({ parent: { run: "gone", iteration: 1 } }),
    );
    expect(() => loadVersion(branch, 0)).toThrow(/分岐元の実行が見つからない/);
    expect(exportableVersions(branch)).toEqual([1]);
  });
});

describe("exportFileName", () => {
  it("names the run, the version and the size, and says when the background is clear", () => {
    const size = { width: 1536, height: 2048 };
    expect(exportFileName("2026-12-25T11-36-32-970Z", 2, size, "png")).toBe(
      "2026-12-25T11-36-32-970Z-v2-1536x2048.png",
    );
    expect(exportFileName("r", 1, size, "jpeg")).toBe("r-v1-1536x2048.jpg");
    expect(exportFileName("r", 1, size, "svg", { transparent: true })).toBe(
      "r-v1-1536x2048-transparent.svg",
    );
  });

  it("gives two exports with other layers left out or another quality two names", () => {
    const size = { width: 256, height: 192 };
    const a = exportFileName("r", 1, size, "png", { transparent: true, omit: ["background"] });
    const b = exportFileName("r", 1, size, "png", { transparent: true, omit: ["midground"] });
    expect(a).toBe("r-v1-256x192-transparent-without-background.png");
    expect(a).not.toBe(b);
    expect(exportFileName("r", 1, size, "png", { transparent: true, omit: ["b", "a/x"] })).toBe(
      "r-v1-256x192-transparent-without-a_x+b.png",
    );
    expect(exportFileName("r", 1, size, "jpeg", { quality: 80 })).toBe("r-v1-256x192-q80.jpg");
    expect(exportFileName("r", 1, size, "png", { quality: 80 })).toBe("r-v1-256x192.png");
  });
});

describe("exports from the local pages", () => {
  it("describes a version, previews it and sends the file, drawn in a child process", async () => {
    const lake = fixture("lake-ridge");
    const dir = runWith([lake]);
    const runs = join(dir, "..");
    const s = await startWatchServer({ runsDir: runs, port: 0 });
    servers.push(s);
    const base = new URL("/api/runs/2026-12-29T00-00-00-000Z/versions/1/", s.url);
    const at = (path: string) => fetch(new URL(path, base));

    const info = await (await at("export-info")).json();
    expect(info).toMatchObject({
      version: 1,
      layers: lake.layers.map((l) => l.id),
      canvas: { width: 256, height: 192 },
      svgLosses: ["粒子（noise）は入りません"],
    });

    const preview = await at("preview?transparent=1&omit=background");
    expect(preview.status).toBe(200);
    expect(preview.headers.get("content-type")).toBe("image/png");
    expect(preview.headers.get("content-disposition")).toBeNull();
    // Drawn at the size asked for, then made small: 4 times 256×192, shrunk to 480 on the long side.
    const large = await at("preview?format=svg&scale=4");
    expect(large.headers.get("content-type")).toBe("image/png");
    const png = Buffer.from(await large.arrayBuffer());
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([480, 360]);
    expect(exportArgs(new URLSearchParams("format=jpeg&quality=80&scale=2"), true)).toEqual([
      "--format",
      "jpeg",
      "--scale",
      "2",
      "--quality",
      "80",
      "--fit",
      "480",
    ]);

    const file = await at("export?format=png&scale=2&transparent=1&omit=background");
    expect(file.status).toBe(200);
    expect(file.headers.get("content-disposition")).toContain(
      "2026-12-29T00-00-00-000Z-v1-512x384-transparent-without-background.png",
    );
    expect(Buffer.from(await file.arrayBuffer()).readUInt32BE(16)).toBe(512);

    const bad = await at("export?format=jpeg&transparent=1");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain("JPEG");
    expect((await at("export-info?x")).status).toBe(200);
    expect((await fetch(new URL("/api/runs/missing/versions/1/export", s.url))).status).toBe(404);
    expect((await at("../9/export-info")).status).toBe(404);
  });

  it("does not start an export the page no longer wants", async () => {
    const dir = runWith([fixture("lake-ridge")]);
    const stop = new AbortController();
    stop.abort();
    await expect(runExport(dir, 1, new URLSearchParams(), true, stop.signal)).rejects.toThrow();
  });
});
