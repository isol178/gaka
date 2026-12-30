// A video of how a painting was made, as MP4 or GIF (docs/plans/web-ui-refresh.md, P8). Each frame
// adds to the one before (BrushReplay) and goes to ffmpeg, which has to be installed: it does not
// come with Gaka, and nothing else needs it (D13, D14). Used by gaka export.
import { spawn } from "node:child_process";
import { accessSync, constants, mkdtempSync, renameSync, rmSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import type { Painting } from "@gaka/dsl";
import { BrushReplay, type Ctx2D, replayFrames } from "@gaka/renderer";
import { createCanvas, registerFonts } from "@gaka/renderer/node";
import { ExportError, type VideoFormat } from "./export-plan.ts";
import { changedLayers } from "./session.ts";

export const VIDEO_FPS = 15;
/** How long the finished picture stays at the end, and each version before it. */
const LAST_SECONDS = 2;
const EACH_SECONDS = 1;
/** The longest a video gets: past it, one frame takes several ops. */
const MOST_SECONDS = 20;
const MOST_SECONDS_WHOLE = 60;

export const NO_FFMPEG =
  "動画と GIF の書き出しには ffmpeg が必要です。Mac では brew install ffmpeg で入れられます";

/** Whether ffmpeg can be run from here. */
export function hasFfmpeg(path = process.env.PATH ?? ""): boolean {
  const names = process.platform === "win32" ? ["ffmpeg.exe"] : ["ffmpeg"];
  return path.split(delimiter).some((dir) =>
    names.some((name) => {
      try {
        if (dir !== "") accessSync(join(dir, name), constants.X_OK);
        return dir !== "";
      } catch {
        return false;
      }
    }),
  );
}

/** One version in a video: painted over `frames` frames, then held. */
interface Part {
  painting: Painting;
  /** The layers painted op by op; none for a picture that is only shown. */
  layers: string[];
  steps: number;
  frames: number;
  hold: number;
}

export interface VideoPlan {
  parts: Part[];
  frames: number;
  seconds: number;
}

/**
 * What a video shows, and how long it is, worked out without drawing it. Of one painting: how it is
 * painted. Of several, the versions of a run in order: how the first is painted, then what each
 * changes in the picture before it (D12). `given` is for a first picture that the run did not paint.
 */
export function planVideo(
  paintings: readonly Painting[],
  opts: { given?: boolean } = {},
): VideoPlan {
  const whole = paintings.length > 1;
  const most = (whole ? MOST_SECONDS_WHOLE : MOST_SECONDS) * VIDEO_FPS;
  const last = LAST_SECONDS * VIDEO_FPS;
  // However many versions there are, most of the video is for painting.
  const each = Math.min(EACH_SECONDS * VIDEO_FPS, Math.floor(most / 3 / paintings.length));
  const planned = paintings.map((painting, i) => {
    const layers = i === 0 && opts.given ? [] : changedLayers(paintings[i - 1], painting);
    const steps = replayFrames(painting, layers);
    const alone = MOST_SECONDS * VIDEO_FPS - last;
    return { painting, layers, steps, frames: Math.min(steps, alone) };
  });
  const wanted = planned.reduce((n, p) => n + p.frames, 0);
  const room = most - last - each * (paintings.length - 1);
  const k = Math.min(1, room / Math.max(1, wanted));
  const parts = planned.map((p, i) => ({
    ...p,
    frames: p.frames === 0 ? 0 : Math.max(1, Math.floor(p.frames * k)),
    hold: i === paintings.length - 1 ? last : each,
  }));
  const frames = parts.reduce((n, p) => n + p.frames + p.hold, 0);
  return { parts, frames, seconds: frames / VIDEO_FPS };
}

/** Draws the frames of a plan, one after another, as RGBA. The same buffer comes again for a hold. */
function* framesOf(plan: VideoPlan, size: { width: number; height: number }): Generator<Buffer> {
  const canvas = plan.parts[0]?.painting.canvas;
  if (canvas === undefined) return;
  if (plan.parts.some((p) => p.painting.layers.some((l) => l.ops.some((o) => o.op === "text")))) {
    registerFonts();
  }
  const large = createCanvas(canvas.width, canvas.height);
  const ctx = large.getContext("2d");
  const small = createCanvas(size.width, size.height);
  const out = small.getContext("2d");
  out.imageSmoothingQuality = "high";
  const shot = () => {
    out.drawImage(large, 0, 0, size.width, size.height);
    return Buffer.from(out.getImageData(0, 0, size.width, size.height).data.buffer);
  };
  for (const { painting, layers, steps, frames, hold } of plan.parts) {
    const brush = new BrushReplay(ctx as unknown as Ctx2D, painting, layers);
    let step = 0;
    for (let f = 1; f <= frames; f++) {
      for (const to = Math.round((f * steps) / frames); step < to; step++) brush.next();
      yield shot();
    }
    const still = shot();
    for (let f = 0; f < hold; f++) yield still;
  }
}

/** Runs ffmpeg to its end, feeding it the frames if there are any. */
async function ffmpeg(
  args: string[],
  opts: { signal?: AbortSignal; feed?: Iterable<Buffer>; onFrame?: () => void } = {},
): Promise<void> {
  const { signal, feed, onFrame } = opts;
  signal?.throwIfAborted();
  const child = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    stdio: ["pipe", "ignore", "pipe"],
  });
  // Asked to stop, ffmpeg would first finish the file.
  const stop = () => child.kill("SIGKILL");
  signal?.addEventListener("abort", stop, { once: true });
  let failure: NodeJS.ErrnoException | undefined;
  let said = "";
  let over = false;
  let wake = () => {};
  child.on("error", (err) => {
    failure = err;
  });
  child.stderr.on("data", (chunk: Buffer) => {
    said = (said + chunk.toString("utf8")).slice(-2000);
  });
  child.stdin.on("drain", () => wake());
  // It ended before it had every frame: how it ended says why.
  child.stdin.on("error", () => {});
  const ended = new Promise<number | null>((resolve) => {
    child.on("close", (code) => {
      over = true;
      wake();
      resolve(code);
    });
  });
  try {
    for (const frame of feed ?? []) {
      const room = child.stdin.write(frame);
      onFrame?.();
      // Also lets a request to stop come through while the frames are drawn.
      await new Promise<void>((resolve) => {
        wake = resolve;
        if (room || over) setImmediate(resolve);
      });
      if (over) break;
    }
  } catch (err) {
    stop();
    await ended;
    throw err;
  } finally {
    child.stdin.end();
  }
  const code = await ended;
  signal?.removeEventListener("abort", stop);
  signal?.throwIfAborted();
  if (failure?.code === "ENOENT") throw new ExportError(NO_FFMPEG);
  if (failure !== undefined) throw failure;
  if (code !== 0) {
    throw new ExportError(
      /Unknown encoder .*libx264/.test(said)
        ? "この ffmpeg では H.264 の動画を作れません。libx264 の入った ffmpeg を使ってください"
        : `ffmpeg が失敗しました（${said.trim() || `終了コード ${code}`}）`,
    );
  }
}

// The file says nothing of the run (D16).
const BARE = ["-map_metadata", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact"];

/** Says how the colors are written, so that a player does not have to guess. */
const COLORS = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p";
const COLOR_TAGS = [
  ...["-colorspace", "bt709", "-color_primaries", "bt709"],
  ...["-color_trc", "iec61966-2-1", "-color_range", "tv"],
];

/**
 * Draws the video and writes it to `out`, which is there only once it is whole: until then, and
 * when it fails or is stopped, nothing is left of it.
 */
export async function writeVideo(
  plan: VideoPlan,
  opts: {
    format: VideoFormat;
    size: { width: number; height: number };
    out: string;
    signal?: AbortSignal;
    /** Called after each frame that was drawn. */
    onFrame?: (frame: number, of: number) => void;
  },
): Promise<void> {
  const { format, size, out, signal, onFrame } = opts;
  const dir = mkdtempSync(join(dirname(out), ".gaka-video-"));
  const file = (name: string) => join(dir, name);
  const stopping = signal === undefined ? {} : { signal };
  const frames = ["-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${size.width}x${size.height}`];
  const input = [...frames, "-r", String(VIDEO_FPS), "-i", "pipe:0"];
  let frame = 0;
  const drawn = {
    ...stopping,
    feed: framesOf(plan, size),
    onFrame: () => onFrame?.(++frame, plan.frames),
  };
  try {
    const made = file(`video.${format}`);
    if (format === "mp4") {
      const h264 = ["-c:v", "libx264", "-crf", "23", "-vf", COLORS, ...COLOR_TAGS];
      await ffmpeg([...input, ...h264, "-movflags", "+faststart", ...BARE, made], drawn);
    } else {
      // The 256 colors come from every frame, so all of them have to be there first. They are kept
      // in a file, without loss: in memory they could take gigabytes. QuickTime Animation keeps only
      // what changed between frames, and is much faster to read back than FFV1.
      const all = file("frames.mov");
      const palette = file("palette.png");
      await ffmpeg([...input, "-c:v", "qtrle", "-pix_fmt", "rgb24", all], drawn);
      await ffmpeg(["-i", all, "-vf", "palettegen", "-frames:v", "1", palette], stopping);
      const map = "paletteuse=dither=sierra2_4a:diff_mode=rectangle";
      await ffmpeg(["-i", all, "-i", palette, "-lavfi", map, ...BARE, made], stopping);
    }
    renameSync(made, out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
