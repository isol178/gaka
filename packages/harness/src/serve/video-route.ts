// Videos of how a painting was made, for the local pages (docs/plans/web-ui-refresh.md, P8). Like
// the images, they are made by gaka export in a child process; as that takes seconds, the page is
// told how far it is, and gets the file from an address of its own once it is whole.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadVersionsUpTo } from "../export.ts";
import { MIME, type VideoFormat } from "../export-plan.ts";
import { REPO_ROOT } from "../paths.ts";
import { hasFfmpeg, planVideo } from "../video.ts";
import type { ExportFile } from "./export-route.ts";

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));

/** What the export panel needs to know before a video is made. */
export interface VideoInfo {
  /** Whether ffmpeg is here, which makes the video. */
  ready: boolean;
  /** How long a video of this version alone is. */
  seconds: number;
  /** Of every version up to this one, when there is more than one. */
  whole?: { seconds: number; versions: number };
}

export function videoInfo(runDir: string, version: number): VideoInfo {
  const all = loadVersionsUpTo(runDir, version);
  const last = all.at(-1);
  if (last?.version !== version) throw new Error(`反復 ${version} の絵はありません`);
  const paintings = all.map((v) => v.painting);
  const whole = all.length > 1 ? planVideo(paintings, { given: all[0]?.version === 0 }) : undefined;
  return {
    ready: hasFfmpeg(),
    seconds: planVideo([last.painting]).seconds,
    ...(whole === undefined ? {} : { whole: { seconds: whole.seconds, versions: all.length } }),
  };
}

/** What the page is told while a video is made, one JSON object a line. */
export type VideoNews = { percent: number } | { url: string; bytes: number } | { error: string };

/** gaka export's arguments for a request of the page. */
export function videoArgs(query: URLSearchParams): string[] {
  const args = ["--format", query.get("format") === "gif" ? "gif" : "mp4"];
  const longSide = query.get("long-side");
  if (longSide !== null && longSide !== "") args.push("--long-side", longSide);
  if (query.get("whole") === "1") args.push("--whole");
  return args;
}

/** How many finished videos are kept for their pages to fetch, which they do at once. */
const KEPT = 4;

export class Videos {
  private readonly files = new Map<string, ExportFile>();
  private readonly going = new Set<AbortController>();
  /** The one being made: a second waits for it, as each takes a whole processor. */
  private last: Promise<unknown> = Promise.resolve();

  /** A finished video, by the name in its address. */
  file(id: string): ExportFile | undefined {
    return this.files.get(id);
  }

  /** Makes a video and says how far it is; the last thing it says is where it is, or why it failed. */
  async make(
    runDir: string,
    version: number,
    query: URLSearchParams,
    tell: (news: VideoNews) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const stop = new AbortController();
    const gone = () => stop.abort();
    signal.addEventListener("abort", gone, { once: true });
    if (signal.aborted) gone();
    this.going.add(stop);
    const before = this.last;
    const work = before
      .catch(() => {})
      .then(() => makeVideo(runDir, version, videoArgs(query), tell, stop.signal));
    this.last = work;
    try {
      const file = await work;
      const id = randomUUID();
      this.files.set(id, file);
      for (const old of [...this.files.keys()].slice(0, -KEPT)) this.files.delete(old);
      tell({ url: `/api/videos/${id}`, bytes: file.data.length });
    } catch (err) {
      tell({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      this.going.delete(stop);
      signal.removeEventListener("abort", gone);
    }
  }

  /** Stops what is being made, and waits until nothing of it is left. */
  async close(): Promise<void> {
    for (const stop of this.going) stop.abort();
    await this.last.catch(() => {});
    this.files.clear();
  }
}

async function makeVideo(
  runDir: string,
  version: number,
  args: string[],
  tell: (news: VideoNews) => void,
  signal: AbortSignal,
): Promise<ExportFile> {
  if (signal.aborted) throw new Error("書き出しを取りやめました");
  const dir = mkdtempSync(join(tmpdir(), "gaka-export-"));
  const out = join(dir, "video");
  const which = [resolve(runDir), "--version", String(version)];
  // Without the tsx command between, a signal goes to gaka itself, which stops ffmpeg.
  const child = spawn(
    process.execPath,
    ["--import", "tsx", CLI, "export", ...which, ...args, "--out", out, "--json"],
    { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] },
  );
  const stop = () => child.kill("SIGTERM");
  signal.addEventListener("abort", stop, { once: true });
  let said = "";
  let made: { name: string; format: VideoFormat } | undefined;
  let rest = "";
  child.stderr.on("data", (chunk: Buffer) => {
    said = (said + chunk.toString("utf8")).slice(-2000);
  });
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const news = JSON.parse(line) as { percent: number } | { name: string; format: VideoFormat };
      if ("percent" in news) tell(news);
      else made = news;
    }
  });
  try {
    const code = await new Promise<number | null>((done, failed) => {
      child.on("error", failed);
      child.on("close", done);
    });
    if (signal.aborted) throw new Error("書き出しを取りやめました");
    if (code !== 0 || made === undefined) {
      throw new Error(said.trim().replace(/^gaka export: /, "") || `終了コード ${code}`);
    }
    return { data: readFileSync(out), type: MIME[made.format], fileName: made.name };
  } finally {
    signal.removeEventListener("abort", stop);
    rmSync(dir, { recursive: true, force: true });
  }
}
