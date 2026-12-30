// Files for the local pages, made once and kept (docs/plans/web-ui-refresh.md, P1 and P2): small
// pictures of a run's PNGs, the worked examples, which are only in the repository as DSL, and what the
// pages need of a run's record. They are made in child processes, so the pages keep answering, and kept
// in .cache/gaka, which can be deleted at any time. Not in runs/: a run's folder is its record, and
// newestRun would take another folder for a run.
import { type ChildProcess, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, type Stats } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO_ROOT } from "../paths.ts";
import { IMAGE_SIZES, type ImageSize } from "./image-size.ts";
import type { KeptDone, KeptJob } from "./kept-job.ts";

export const CACHE_DIR = join(REPO_ROOT, ".cache/gaka");

const CHILD = fileURLToPath(new URL("./kept-child.ts", import.meta.url));
const RUN_HEAD = fileURLToPath(new URL("./run-head.ts", import.meta.url));
const RENDERER_DIR = join(REPO_ROOT, "packages/renderer");

/** Files made at once. The others wait their turn. */
const CHILDREN = 3;
/**
 * How many of those may be worked examples. Each takes seconds, and the history asks for its small
 * pictures meanwhile, so one child always stays free for these.
 */
const EXAMPLES = 2;
/** The jobs that run the scripts of a worked example. */
const isExample = (job: KeptJob) => job.kind === "example" || job.kind === "painting";
/** How long a child waits for another job before it ends and gives its memory back. */
const IDLE_MS = 30_000;

/** Reads the size of a picture a page asks for: undefined for the whole one, null for any other. */
export function imageSize(query: URLSearchParams): ImageSize | undefined | null {
  const asked = query.get("size");
  if (asked === null) return undefined;
  return IMAGE_SIZES.find((s) => String(s) === asked) ?? null;
}

const sha256 = (...parts: (string | Buffer)[]) => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p).update("\0");
  return h.digest("hex");
};

/** Changes with the renderer's own code and with the canvas it draws on, so no old drawing stays. */
export function rendererHash(rendererDir = RENDERER_DIR): string {
  const src = join(rendererDir, "src");
  const canvas = join(rendererDir, "node_modules/@napi-rs/canvas/package.json");
  return sha256(
    ...readdirSync(src)
      .sort()
      .map((f) => readFileSync(join(src, f))),
    existsSync(canvas) ? readFileSync(canvas) : "",
  );
}

/**
 * A file that can be sent: its tag is known at once, its bytes only once it has been made. When
 * everyone who asked for it has gone before its turn came, it is not made.
 */
export interface KeptFile {
  /** Names the content, for ETag: the same tag is the same file. */
  tag: string;
  type: string;
  data: (gone?: AbortSignal) => Promise<Buffer>;
}

/** A job before it is given to a child. */
type Work = KeptJob extends infer J ? (J extends KeptJob ? Omit<J, "id" | "out"> : never) : never;

interface Child {
  process: ChildProcess;
  /** The renderer it has loaded. A child cannot take up code that changed since. */
  renderer: string;
  /** What it is making, if anything. */
  job?: KeptJob | undefined;
  idle?: ReturnType<typeof setTimeout>;
}

/** A file being made or waiting for its turn, and how many requests still want it. */
interface Making {
  job: KeptJob;
  done: Promise<void>;
  wanted: number;
}

interface Waiting {
  renderer: string;
  job: KeptJob;
  run: (child: Child) => void;
  stop: (err: Error) => void;
}

export class KeptFiles {
  private readonly dir: string;
  private readonly children = new Set<Child>();
  private readonly waiting: Waiting[] = [];
  /** Pictures being made, so that two requests for one do not make it twice. */
  private readonly making = new Map<string, Making>();
  private nextId = 1;
  private closed = false;
  /** Names the code that reads a record. */
  private reader: string | undefined;

  constructor(cacheDir = CACHE_DIR) {
    this.dir = cacheDir;
  }

  /** A small WebP of a run's PNG. A file written again has another time or size, so another tag. */
  small(png: string, stat: Stats, size: ImageSize): KeptFile {
    const tag = sha256("small", png, String(stat.mtimeMs), String(stat.size), String(size));
    return this.kept(tag, "webp", "", { kind: "shrink", png, size });
  }

  /** A worked example, drawn from its file: a WebP of the size asked for, or else the whole PNG. */
  example(file: string, hash: string, size: ImageSize | undefined): KeptFile {
    const renderer = rendererHash();
    const tag = sha256("example", hash, renderer, String(size));
    const lines = this.path("images", sha256("painting", hash), "json");
    const work: Work = {
      kind: "example",
      file,
      hash,
      lines,
      ...(size !== undefined ? { size } : {}),
    };
    return this.kept(tag, size === undefined ? "png" : "webp", renderer, work);
  }

  /** The painting of a worked example with the lines of its scripts, which its file leaves out. */
  examplePainting(file: string, hash: string): KeptFile {
    const tag = sha256("painting", hash);
    return this.kept(tag, "json", "", { kind: "painting", file, hash });
  }

  /**
   * A run's session.json as the history needs it ("head") or as a page gets the whole of it
   * ("record"). A record written again has another time or size, so another tag.
   */
  session(kind: "head" | "record", file: string, stat: Stats): KeptFile {
    // Changed code would give other parts of the same file.
    this.reader ??= sha256(readFileSync(RUN_HEAD));
    const tag = sha256(kind, this.reader, file, String(stat.mtimeMs), String(stat.size));
    return this.kept(tag, "json", "", { kind, file });
  }

  /** Ends the children. A file still being made is given up. */
  close(): void {
    this.closed = true;
    for (const c of this.children) this.drop(c);
    for (const w of this.waiting.splice(0)) w.stop(new Error("the server is closing"));
  }

  private path(folder: "runs" | "images", tag: string, ext: string): string {
    return join(this.dir, folder, `${tag}.${ext}`);
  }

  private kept(tag: string, ext: "png" | "webp" | "json", renderer: string, work: Work): KeptFile {
    const folder = work.kind === "head" || work.kind === "record" ? "runs" : "images";
    const out = this.path(folder, tag, ext);
    const data = async (gone?: AbortSignal) => {
      if (!existsSync(out)) {
        const making =
          this.making.get(tag) ??
          this.begin(tag, renderer, {
            ...work,
            id: this.nextId++,
            out,
          });
        making.wanted++;
        const leave = () => {
          if (--making.wanted === 0) this.giveUp(tag, making);
        };
        gone?.addEventListener("abort", leave, { once: true });
        await making.done.finally(() => gone?.removeEventListener("abort", leave));
      }
      return readFile(out);
    };
    return { tag, type: ext === "json" ? "application/json" : `image/${ext}`, data };
  }

  private begin(tag: string, renderer: string, job: KeptJob): Making {
    const making: Making = { job, wanted: 0, done: this.make(renderer, job) };
    this.making.set(tag, making);
    const over = () => {
      if (this.making.get(tag) === making) this.making.delete(tag);
    };
    making.done.then(over, over);
    return making;
  }

  /** Takes a file nobody wants any more out of the waiting list. One already begun is finished. */
  private giveUp(tag: string, making: Making): void {
    if (this.making.get(tag) !== making) return;
    const at = this.waiting.findIndex((w) => w.job === making.job);
    if (at < 0) return;
    this.making.delete(tag);
    this.waiting.splice(at, 1)[0]?.stop(new Error("nobody waits for this file any more"));
  }

  private async make(renderer: string, job: KeptJob): Promise<void> {
    mkdirSync(dirname(job.out), { recursive: true });
    const child = await this.free(renderer, job);
    try {
      await new Promise<void>((resolve, reject) => {
        const settle = (then: () => void) => {
          child.process.off("message", answered);
          child.process.off("exit", ended);
          child.process.off("error", ended);
          then();
        };
        const answered = (done: KeptDone) =>
          settle(() => (done.error === undefined ? resolve() : reject(new Error(done.error))));
        const ended = () => settle(() => reject(new Error("the process that draws ended")));
        child.process.on("message", answered);
        child.process.on("exit", ended);
        child.process.on("error", ended);
        // One that has just gone shows by its exit, not here.
        child.process.send(job, () => {});
      });
    } finally {
      this.release(child);
    }
  }

  /** Whether a job may begin now. */
  private hasRoom(job: KeptJob): boolean {
    const busy = [...this.children].flatMap((c) => c.job ?? []);
    if (busy.length >= CHILDREN) return false;
    return !isExample(job) || busy.filter(isExample).length < EXAMPLES;
  }

  /** A child for a job that has this renderer loaded ("" for any), once there is room for it. */
  private free(renderer: string, job: KeptJob): Promise<Child> {
    if (this.closed) return Promise.reject(new Error("the server is closing"));
    if (!this.hasRoom(job)) {
      return new Promise((run, stop) => this.waiting.push({ renderer, job, run, stop }));
    }
    const free = [...this.children].filter((c) => c.job === undefined);
    const ready = free.find((c) => renderer === "" || c.renderer === renderer);
    if (ready !== undefined) return Promise.resolve(this.take(ready, job));
    if (this.children.size >= CHILDREN && free[0] !== undefined) this.drop(free[0]);
    return Promise.resolve(this.take(this.start(), job));
  }

  private start(): Child {
    const child: Child = {
      process: fork(CHILD, [], {
        env: {},
        execArgv: ["--disable-warning=ExperimentalWarning"],
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      }),
      renderer: rendererHash(),
    };
    this.children.add(child);
    child.process.on("exit", () => this.children.delete(child));
    // One that cannot start also ends; without a listener the error would end the server.
    child.process.on("error", () => this.children.delete(child));
    return child;
  }

  private take(child: Child, job: KeptJob): Child {
    clearTimeout(child.idle);
    child.job = job;
    return child;
  }

  private drop(child: Child): void {
    clearTimeout(child.idle);
    this.children.delete(child);
    child.process.kill();
  }

  private release(child: Child): void {
    child.job = undefined;
    child.idle = setTimeout(() => this.drop(child), IDLE_MS);
    child.idle.unref();
    // Small pictures first: they are quick, and a list of them is on a page someone looks at.
    const next =
      this.waiting.find((w) => w.job.kind === "shrink") ??
      this.waiting.find((w) => !isExample(w.job)) ??
      // Someone has pressed the button to replay it.
      this.waiting.find((w) => w.job.kind === "painting" && this.hasRoom(w.job)) ??
      this.waiting.find((w) => this.hasRoom(w.job));
    if (next === undefined) return;
    this.waiting.splice(this.waiting.indexOf(next), 1);
    void this.free(next.renderer, next.job).then(next.run, next.stop);
  }
}
