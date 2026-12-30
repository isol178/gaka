import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Painting } from "@gaka/dsl";
import { type Ctx2D, render } from "@gaka/renderer";
import { createCanvas, registerFonts } from "@gaka/renderer/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ExportError,
  exportFileName,
  hasFfmpeg,
  loadVersionsUpTo,
  planVideo,
  REPO_ROOT,
  startWatchServer,
  VIDEO_FPS,
  videoSize,
  type WatchServer,
  writeVideo,
} from "../src/index.ts";
import { makeVideo } from "../src/serve/app/load.ts";
import { type VideoNews, Videos, videoArgs } from "../src/serve/video-route.ts";

const fixture = (name: string): Painting =>
  JSON.parse(
    readFileSync(join(REPO_ROOT, "packages/dsl/test/fixtures/valid", `${name}.json`), "utf8"),
  ) as Painting;

type Layers = Painting["layers"];
const withLayers = (p: Painting, layers: Painting["layers"][number][]): Painting => ({
  ...p,
  layers: layers as unknown as Layers,
});

let dir: string;
const servers: WatchServer[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gaka-video-test-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const s of servers.splice(0)) await s.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A run in `dir` with the given paintings as iterations 1, 2, ... */
function runWith(paintings: Painting[], name = "run"): string {
  const run = join(dir, "runs", name);
  mkdirSync(run, { recursive: true });
  paintings.forEach((painting, i) => {
    const file = join(run, `iter-${String(i + 1).padStart(2, "0")}.json`);
    writeFileSync(file, JSON.stringify({ index: i + 1, painting, brief: "SECRET-BRIEF" }));
  });
  return run;
}

const lake = fixture("lake-ridge");
const ops = (p: Painting) => p.layers.reduce((n, l) => n + l.ops.length, 0);

describe("videoSize", () => {
  it("makes the long side 640 unless asked, never larger than the painting, and even", () => {
    expect(videoSize({ width: 1024, height: 768 })).toEqual({ width: 640, height: 480 });
    expect(videoSize({ width: 768, height: 1024 }, 1024)).toEqual({ width: 768, height: 1024 });
    expect(videoSize({ width: 257, height: 191 })).toEqual({ width: 258, height: 192 });
    expect(videoSize({ width: 1000, height: 333 })).toEqual({ width: 640, height: 214 });
    expect(() => videoSize({ width: 1024, height: 768 }, 1.5)).toThrow(ExportError);
    expect(() => videoSize({ width: 1024, height: 768 }, 0)).toThrow(ExportError);
  });
});

describe("planVideo", () => {
  it("gives each op a frame, then shows the finished picture for two seconds", () => {
    const plan = planVideo([lake]);
    expect(plan.parts).toHaveLength(1);
    expect(plan.parts[0]).toMatchObject({ steps: ops(lake), frames: ops(lake), hold: 30 });
    expect(plan.seconds).toBeCloseTo((ops(lake) + 30) / VIDEO_FPS);
  });

  it("puts several ops into a frame rather than go past 20 seconds", () => {
    const layer = lake.layers[0];
    if (layer === undefined) throw new Error("no layer");
    const op = layer.ops[0] as (typeof layer.ops)[number];
    const long = withLayers(lake, [{ ...layer, ops: Array(1000).fill(op) as typeof layer.ops }]);
    const plan = planVideo([long]);
    expect(plan.parts[0]?.steps).toBe(1000);
    expect(plan.seconds).toBe(20);
    // Every version of a run: a minute at most, and each version still has a frame of its own.
    const versions = Array.from({ length: 30 }, (_, i) => ({
      ...long,
      layers: [{ ...long.layers[0], id: `l${i}` }] as unknown as Layers,
    }));
    const whole = planVideo(versions);
    expect(whole.seconds).toBeLessThanOrEqual(60);
    expect(whole.seconds).toBeGreaterThan(50);
    expect(whole.parts.every((p) => p.frames > 0 && p.hold > 0)).toBe(true);
  });

  it("paints of a later version only what it changed, and shows a given picture as it is", () => {
    const [first, ...rest] = lake.layers;
    const top = rest.at(-1);
    if (first === undefined || top === undefined) throw new Error("no layers");
    const changed = withLayers(lake, [
      first,
      ...rest.slice(0, -1),
      { ...top, ops: [...top.ops, ...top.ops] as typeof top.ops },
    ]);
    const plan = planVideo([lake, changed]);
    expect(plan.parts[1]).toMatchObject({
      layers: [top.id],
      steps: 2 * top.ops.length,
      hold: 30,
    });
    expect(plan.parts[0]?.hold).toBe(15);
    const given = planVideo([lake, changed], { given: true });
    expect(given.parts[0]).toMatchObject({ layers: [], frames: 0, hold: 15 });
    // Nothing changed: it is shown all the same.
    expect(planVideo([lake, lake]).parts[1]).toMatchObject({ frames: 0, hold: 30 });
  });
});

describe("loadVersionsUpTo", () => {
  it("gives the versions in order, up to the one asked for", () => {
    const run = runWith([lake, fixture("book-fair-poster"), lake]);
    expect(loadVersionsUpTo(run, 2).map((v) => v.version)).toEqual([1, 2]);
    expect(loadVersionsUpTo(run, 0)).toEqual([]);
  });
});

describe("without ffmpeg", () => {
  it("is found on the PATH, or not", () => {
    expect(hasFfmpeg("")).toBe(false);
    expect(hasFfmpeg(dir)).toBe(false);
    const fake = join(dir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
    writeFileSync(fake, "");
    chmodSync(fake, 0o755);
    expect(hasFfmpeg(`/nowhere:${dir}`)).toBe(true);
  });

  it("says how to get it, and leaves nothing behind", async () => {
    vi.stubEnv("PATH", dir);
    const size = videoSize(lake.canvas);
    const video = { format: "mp4" as const, size, out: join(dir, "v.mp4") };
    await expect(writeVideo(planVideo([lake]), video)).rejects.toThrow(/brew install ffmpeg/);
    expect(readdirSync(dir)).toEqual([]);
  });
});

it("names a video after the version and the size, and says when it has the versions before", () => {
  const size = { width: 640, height: 480 };
  expect(exportFileName("r", 3, size, "mp4")).toBe("r-v3-640x480.mp4");
  expect(exportFileName("r", 3, size, "gif", { whole: true })).toBe("r-v3-whole-640x480.gif");
});

it("reads a request of the page as gaka export's arguments", () => {
  expect(videoArgs(new URLSearchParams("format=gif&long-side=1024&whole=1"))).toEqual([
    "--format",
    "gif",
    "--long-side",
    "1024",
    "--whole",
  ]);
  expect(videoArgs(new URLSearchParams("format=png"))).toEqual(["--format", "mp4"]);
});

// CI installs ffmpeg, so there these always run; a computer without it still passes the rest.
describe.runIf(hasFfmpeg() || process.env.CI !== undefined)("with ffmpeg", () => {
  const probe = (file: string) => {
    const args = ["-v", "error", "-of", "json", "-show_streams", "-show_format", file];
    const { streams, format } = JSON.parse(execFileSync("ffprobe", args, { encoding: "utf8" }));
    return { ...streams[0], duration: Number(format.duration), tags: format.tags ?? {} };
  };

  /** How far the last frame is from the painting made as small, on average, of 255. */
  function awayFromPicture(file: string, p: Painting): number {
    const { width, height } = videoSize(p.canvas);
    const raw = ["-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"];
    const args = ["-v", "error", "-i", file, ...raw];
    const shown = execFileSync("ffmpeg", args, { maxBuffer: 1 << 30 });
    const last = shown.subarray(-width * height * 4);
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    const picture = createCanvas(p.canvas.width, p.canvas.height);
    registerFonts();
    render(picture.getContext("2d") as unknown as Ctx2D, p);
    ctx.drawImage(picture, 0, 0, width, height);
    const want = ctx.getImageData(0, 0, width, height).data;
    let sum = 0;
    for (let i = 0; i < want.length; i++) sum += Math.abs((want[i] ?? 0) - (last[i] ?? 0));
    return sum / want.length;
  }

  it.each([
    ["mp4", "h264"],
    ["gif", "gif"],
  ] as const)("makes a %s that ends on the picture", async (format, codec) => {
    const poster = fixture("lettered-poster");
    const plan = planVideo([poster]);
    const size = videoSize(poster.canvas);
    const out = join(dir, `v.${format}`);
    const seen: number[] = [];
    await writeVideo(plan, { format, size, out, onFrame: (n) => seen.push(n) });
    expect(seen).toEqual(Array.from({ length: plan.frames }, (_, i) => i + 1));
    expect(readdirSync(dir)).toEqual([`v.${format}`]);
    const v = probe(out);
    expect(v).toMatchObject({ codec_name: codec, ...size });
    expect(Math.abs(v.duration - plan.seconds)).toBeLessThan(0.15);
    expect(awayFromPicture(out, poster)).toBeLessThan(4);
  });

  it("stops at once, and leaves nothing behind", async () => {
    const stop = new AbortController();
    const out = join(dir, "v.gif");
    const video = {
      format: "gif" as const,
      size: videoSize(lake.canvas),
      out,
      signal: stop.signal,
      onFrame: (n: number) => n === 5 && stop.abort(),
    };
    await expect(writeVideo(planVideo([lake]), video)).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("makes one from the local pages, says how far it is and hands over the file", async () => {
    runWith([lake, fixture("fruit-on-cloth")]);
    const s = await startWatchServer({ runsDir: join(dir, "runs"), port: 0 });
    servers.push(s);
    const base = new URL("/api/runs/run/versions/2/", s.url);
    const info = await (await fetch(new URL("video-info", base))).json();
    expect(info).toMatchObject({ ready: true, whole: { versions: 2 } });
    expect(info.whole.seconds).toBeGreaterThan(info.seconds);
    expect((await fetch(new URL("../9/video-info", base))).status).toBe(404);

    const told: number[] = [];
    const url = new URL("video?format=mp4&whole=1", base).href;
    const made = await makeVideo(url, (n) => told.push(n), new AbortController().signal);
    if ("error" in made) throw new Error(made.error);
    expect(told.at(-1)).toBe(100);
    expect(told).toEqual([...told].sort((a, b) => a - b));
    const res = await fetch(new URL(made.url, s.url));
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("content-disposition")).toMatch(/run-v2-whole-\d+x\d+\.mp4$/);
    const data = Buffer.from(await res.arrayBuffer());
    expect(data.length).toBe(made.bytes);
    expect(data.includes("SECRET-BRIEF")).toBe(false);
    expect((await fetch(new URL("/api/videos/none", s.url))).status).toBe(404);

    const bad = new URL("video?format=mp4&long-side=3", base).href;
    expect(await makeVideo(bad, () => {}, new AbortController().signal)).toEqual({
      error: expect.stringContaining("16 以上"),
    });
  });

  it("stops the work when the page no longer wants it", async () => {
    const run = runWith([lake]);
    const temp = join(dir, "temp");
    mkdirSync(temp);
    vi.stubEnv("TMPDIR", temp);
    const videos = new Videos();
    const stop = new AbortController();
    const news: VideoNews[] = [];
    const tell = (n: VideoNews) => {
      news.push(n);
      if ("percent" in n && n.percent > 5) stop.abort();
    };
    await videos.make(run, 1, new URLSearchParams("format=mp4"), tell, stop.signal);
    expect(news.at(-1)).toEqual({ error: "書き出しを取りやめました" });
    // tsx keeps a cache of its own there.
    expect(readdirSync(temp).filter((f) => f.startsWith("gaka-"))).toEqual([]);
    await videos.close();
  });
});
