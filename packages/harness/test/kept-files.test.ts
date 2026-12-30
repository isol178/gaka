import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Painting } from "@gaka/dsl";
import { renderPainting } from "@gaka/renderer/node";
import { afterEach, describe, expect, it } from "vitest";
import {
  drawExample,
  drawScripts,
  type Example,
  REPO_ROOT,
  type RunSummary,
  startWatchServer,
  type WatchServer,
  writeExample,
} from "../src/index.ts";
import { imageSize, KeptFiles, rendererHash } from "../src/serve/kept-files.ts";

const dirs: string[] = [];
const servers: WatchServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "gaka-images-"));
  dirs.push(d);
  return d;
}

const painting = (color: string): Painting => ({
  version: "0.1",
  canvas: { width: 800, height: 600, seed: 1 },
  layers: [{ id: "ground", ops: [{ op: "fill", color }] }],
});

/** A finished run with one version, as far as the history reads it. */
function writeRun(dir: string, color: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "iter-01.png"), renderPainting(painting(color)).png);
  const usage = { inputTokens: 0, outputTokens: 0, imageTokens: 0 };
  writeFileSync(
    join(dir, "session.json"),
    JSON.stringify({
      brief: "A lake",
      status: "done",
      iterations: [{ index: 1 }],
      usage: { planner: usage, painter: usage, critic: usage },
    }),
  );
}

async function serve(runsDir: string, more: { cacheDir?: string; examplesDir?: string } = {}) {
  const cacheDir = more.cacheDir ?? tempDir();
  const s = await startWatchServer({ runsDir, port: 0, ...more, cacheDir });
  servers.push(s);
  return {
    get: (path: string, etag?: string | null) =>
      fetch(new URL(path, s.url), etag ? { headers: { "if-none-match": etag } } : {}),
    url: s.url,
    kept: () => {
      const dir = join(cacheDir, "images");
      return existsSync(dir) ? readdirSync(dir) : [];
    },
  };
}

const isWebp = (data: Buffer) =>
  data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP";
const bytes = async (res: Response) => Buffer.from(await res.arrayBuffer());

describe("imageSize", () => {
  it("takes only the sizes the pages use", () => {
    const read = (q: string) => imageSize(new URLSearchParams(q));
    expect(read("")).toBeUndefined();
    expect(read("size=384")).toBe(384);
    for (const q of ["size=", "size=385", "size=0384", "size=1e9", "size=-1"]) {
      expect(read(q), q).toBeNull();
    }
  });
});

describe("small pictures of a run", () => {
  it("are made once, kept outside the run, and sent again only when they changed", async () => {
    const runs = tempDir();
    const run = join(runs, "a");
    writeRun(run, "#336699");
    const before = readdirSync(run);
    const s = await serve(runs);

    const first = await s.get("/runs/a/iter-01.png?size=384");
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("image/webp");
    expect(isWebp(await bytes(first))).toBe(true);
    const tag = first.headers.get("etag");
    expect(tag).toBeTruthy();
    const again = await s.get("/runs/a/iter-01.png?size=384", tag);
    expect(again.status).toBe(304);
    expect((await bytes(again)).length).toBe(0);
    expect(s.kept()).toHaveLength(1);
    expect(readdirSync(run)).toEqual(before);

    // Painted again in the same folder: the same address now gives the new picture.
    writeRun(run, "#993333");
    const next = await s.get("/runs/a/iter-01.png?size=384", tag);
    expect(next.status).toBe(200);
    expect(next.headers.get("etag")).not.toBe(tag);
  });

  it("leave the whole picture as it is", async () => {
    const runs = tempDir();
    writeRun(join(runs, "a"), "#336699");
    const s = await serve(runs);
    const whole = await s.get("/runs/a/iter-01.png");
    expect(whole.headers.get("content-type")).toBe("image/png");
    expect(await bytes(whole)).toEqual(readFileSync(join(runs, "a/iter-01.png")));
    const again = await s.get("/runs/a/iter-01.png", whole.headers.get("etag"));
    expect(again.status).toBe(304);
    expect(s.kept()).toEqual([]);
  });

  it("are refused like the whole ones, and in any other size", async () => {
    const runs = tempDir();
    writeRun(join(runs, "a"), "#336699");
    writeFileSync(join(runs, "a", "secret.png"), "x");
    const s = await serve(runs);
    expect((await s.get("/runs/a/iter-01.png?size=999")).status).toBe(400);
    for (const path of ["/runs/a/secret.png", "/runs/a/iter-09.png", "/runs/..%2Fa/iter-01.png"]) {
      expect((await s.get(`${path}?size=384`)).status, path).toBe(404);
    }
    const status = await new Promise((resolve, reject) => {
      const headers = { host: "evil.example" };
      request(new URL("/runs/a/iter-01.png?size=384", s.url), { headers }, (res) => {
        res.resume();
        resolve(res.statusCode);
      })
        .on("error", reject)
        .end();
    });
    expect(status).toBe(403);
    expect(s.kept()).toEqual([]);
  });

  it("give way to the whole file when it cannot be read as a picture", async () => {
    const runs = tempDir();
    writeRun(join(runs, "a"), "#336699");
    writeFileSync(join(runs, "a/iter-01.png"), "not a picture");
    const s = await serve(runs);
    const res = await s.get("/runs/a/iter-01.png?size=384");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("not a picture");
    const { runs: list } = (await (await s.get("/api/runs")).json()) as { runs: RunSummary[] };
    expect(list[0]).toMatchObject({ image: "iter-01.png", imageSize: null });
  });

  it("end in an error, and not the server, when the whole file cannot be read either", async () => {
    const runs = tempDir();
    writeRun(join(runs, "a"), "#336699");
    mkdirSync(join(runs, "a/iter-02.png"));
    const s = await serve(runs);
    expect((await s.get("/runs/a/iter-02.png?size=384")).status).toBe(500);
    expect((await s.get("/runs/a/iter-01.png?size=384")).status).toBe(200);
  });

  it("have the size of the whole picture in the history, to keep their place free", async () => {
    const runs = tempDir();
    writeRun(join(runs, "a"), "#336699");
    const s = await serve(runs);
    const { runs: list } = (await (await s.get("/api/runs")).json()) as { runs: RunSummary[] };
    expect(list[0]?.imageSize).toEqual({ width: 800, height: 600 });
  });
});

const example = (id: string, color: string): Example => ({
  id,
  title: id,
  category: "landscape",
  brief: "A lake",
  canvas: { width: 800, height: 600 },
  painting: painting(color),
  models: { painter: "p", critic: "c" },
  costUsd: 0,
  iterations: 1,
  paintedOn: "2026-12-30",
});

describe("pictures of the worked examples", () => {
  it("are drawn once, also for the next server, until the example changes", async () => {
    const examplesDir = tempDir();
    const cacheDir = tempDir();
    writeExample(example("lake", "#336699"), examplesDir);
    const path = "/api/examples/lake/image?size=768";
    const s = await serve(tempDir(), { examplesDir, cacheDir });
    // Two at once are one drawing.
    const [a, b] = await Promise.all([s.get(path), s.get(path)]);
    expect(isWebp(await bytes(a))).toBe(true);
    expect(await bytes(b)).toBeTruthy();
    const tag = a.headers.get("etag");
    // The picture, and the painting with its lines that every size of it is drawn from.
    const pictures = () => s.kept().filter((f) => f.endsWith(".webp"));
    expect(pictures()).toHaveLength(1);
    expect(s.kept()).toHaveLength(2);
    const made = statSync(join(cacheDir, "images", pictures()[0] ?? "")).mtimeMs;

    const other = await serve(tempDir(), { examplesDir, cacheDir });
    const same = await other.get(path);
    expect(same.headers.get("etag")).toBe(tag);
    expect(statSync(join(cacheDir, "images", pictures()[0] ?? "")).mtimeMs).toBe(made);

    writeExample(example("lake", "#993333"), examplesDir);
    const changed = await s.get(path, tag);
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(tag);
    expect((await s.get("/api/examples/lake/image?size=1")).status).toBe(400);
  });

  it("show the lines of their scripts, which the process that draws computes again", async () => {
    const examplesDir = tempDir();
    const e = example("rain", "#336699");
    const code = ["return [{ points: [[0.1, 0.1, 0.05], [Math.random(), 0.5, 0.05]] }];"];
    e.painting.layers[0]?.ops.push({ op: "script", palette: ["#ffffff"], code } as never);
    const drawn = await drawScripts(e.painting);
    if (!drawn.ok) throw new Error(drawn.errors.join("; "));
    const lines = drawn.value.layers.flatMap((l) =>
      l.ops.flatMap((o) => (o.op === "script" ? [o.drawn] : [])),
    );
    const drawnSha256 = createHash("sha256").update(JSON.stringify(lines)).digest("hex");
    writeExample({ ...e, drawnSha256 }, examplesDir);
    const cacheDir = tempDir();
    const s = await serve(tempDir(), { examplesDir, cacheDir });
    const whole = await bytes(await s.get("/api/examples/rain/image"));
    const { png } = renderPainting(await drawExample({ ...e, drawnSha256 }));
    expect(whole.equals(png)).toBe(true);
    // The lines were kept with the picture, so a page that replays it need not wait for them again.
    const kept = () => s.kept().filter((f) => f.endsWith(".json"));
    expect(kept()).toHaveLength(1);
    const replayed = async () => {
      const res = await s.get("/api/examples/rain/painting");
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toEqual(drawn.value);
    };
    await replayed();
    // Also when nobody has looked at the picture yet.
    rmSync(join(cacheDir, "images", kept()[0] ?? ""));
    await replayed();
    expect((await s.get("/api/examples/none/painting")).status).toBe(404);
  });

  it("are drawn again when the renderer changes", () => {
    const copy = tempDir();
    cpSync(join(REPO_ROOT, "packages/renderer/src"), join(copy, "src"), { recursive: true });
    const before = rendererHash(copy);
    expect(rendererHash(copy)).toBe(before);
    copyFileSync(join(copy, "src/prng.ts"), join(copy, "src/other.ts"));
    expect(rendererHash(copy)).not.toBe(before);
  });

  it("do not keep the server from ending while they are drawn", async () => {
    const examplesDir = tempDir();
    const ids = ["a", "b", "c", "d"];
    for (const [i, id] of ids.entries()) writeExample(example(id, `#33669${i}`), examplesDir);
    const s = await startWatchServer({
      runsDir: tempDir(),
      port: 0,
      examplesDir,
      cacheDir: tempDir(),
    });
    const asked = ids.map((id) => fetch(new URL(`/api/examples/${id}/image`, s.url)));
    const done = Promise.allSettled(asked.map(async (r) => (await r).arrayBuffer()));
    await fetch(new URL("/app/", s.url));
    await s.close();
    await done;
  });
});

describe("the order pictures are made in", () => {
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");

  /** Examples whose file does not end until it is written to, so drawing them takes as long. */
  function setUp() {
    const dir = tempDir();
    const cacheDir = tempDir();
    const images = new KeptFiles(cacheDir);
    const png = join(dir, "whole.png");
    writeFileSync(png, renderPainting(painting("#336699")).png);
    const slow = ["slow-1", "slow-2"].map((id) => {
      const file = join(dir, id);
      execFileSync("mkfifo", [file]);
      const done = images.example(file, id, 384).data();
      return { file, done: done.catch((err: unknown) => String(err)) };
    });
    const real = (color: string) => {
      const file = join(dir, `${color.slice(1)}.json`);
      const text = JSON.stringify(example("e", color));
      writeFileSync(file, text);
      return images.example(file, sha(text), 384);
    };
    const kept = (tag: string) => existsSync(join(cacheDir, "images", `${tag}.webp`));
    return { images, png, slow, real, kept };
  }

  it("does not let small pictures wait for worked examples", async () => {
    const { images, png, slow, real } = setUp();
    const waiting = real("#112233").data();
    const refused = expect(waiting).rejects.toThrow(/closing/);
    expect(isWebp(await images.small(png, statSync(png), 384).data())).toBe(true);
    images.close();
    await refused;
    await Promise.all(slow.map((s) => s.done));
  });

  it("leaves out pictures nobody waits for any more", async () => {
    const { images, slow, real, kept } = setUp();
    const [left, shared] = [real("#112233"), real("#223344")];
    const gone = new AbortController();
    const refused = expect(left.data(gone.signal)).rejects.toThrow(/nobody/);
    const one = shared.data(gone.signal);
    const other = shared.data();
    gone.abort();
    await refused;
    // Its turn comes when one of the two being drawn is over.
    writeFileSync(slow[0]?.file ?? "", "not an example");
    expect(await slow[0]?.done).toMatch(/changed/);
    expect(isWebp(await other)).toBe(true);
    expect(isWebp(await one)).toBe(true);
    expect(kept(left.tag)).toBe(false);
    // Asked for again, it is made after all.
    expect(isWebp(await left.data())).toBe(true);
    images.close();
    await slow[1]?.done;
  });
});
