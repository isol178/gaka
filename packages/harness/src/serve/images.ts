// Pictures for the local pages, made once and kept (docs/plans/web-ui-refresh.md, P1): small ones of
// a run's PNGs, and the worked examples, which are only in the repository as DSL. They are drawn in
// child processes, so the pages keep answering, and kept in .cache/gaka, which can be deleted at any
// time. Not in runs/: a run's folder is its record, and newestRun would take another folder for a run.
import { type ChildProcess, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, type Stats } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO_ROOT } from "../paths.ts";
import type { ImageDone, ImageJob } from "./image-job.ts";
import { IMAGE_SIZES, type ImageSize } from "./image-size.ts";

export const CACHE_DIR = join(REPO_ROOT, ".cache/gaka");

const CHILD = fileURLToPath(new URL("./image-child.ts", import.meta.url));
const RENDERER_DIR = join(REPO_ROOT, "packages/renderer");

/** Pictures made at once. The others wait their turn. */
const CHILDREN = 2;
/** How long a child waits for another picture before it ends and gives its memory back. */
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

/** A picture that can be sent: its tag is known at once, its bytes only once it has been made. */
export interface KeptImage {
  /** Names the content, for ETag: the same tag is the same picture. */
  tag: string;
  type: string;
  data: () => Promise<Buffer>;
}

/** A job before it is given to a child. */
type Work = ImageJob extends infer J ? (J extends ImageJob ? Omit<J, "id" | "out"> : never) : never;

interface Child {
  process: ChildProcess;
  /** The renderer it has loaded. A child cannot take up code that changed since. */
  renderer: string;
  busy: boolean;
  idle?: ReturnType<typeof setTimeout>;
}

export class Images {
  private readonly dir: string;
  private readonly children = new Set<Child>();
  private readonly waiting: {
    renderer: string;
    run: (child: Child) => void;
    stop: (err: Error) => void;
  }[] = [];
  /** Pictures being made, so that two requests for one do not make it twice. */
  private readonly making = new Map<string, Promise<void>>();
  private nextId = 1;
  private closed = false;

  constructor(cacheDir = CACHE_DIR) {
    this.dir = join(cacheDir, "images");
  }

  /** A small WebP of a run's PNG. A file written again has another time or size, so another tag. */
  small(png: string, stat: Stats, size: ImageSize): KeptImage {
    const tag = sha256("small", png, String(stat.mtimeMs), String(stat.size), String(size));
    return this.kept(tag, "webp", "", { kind: "shrink", png, size });
  }

  /** A worked example, drawn from its file: a WebP of the size asked for, or else the whole PNG. */
  example(file: string, hash: string, size: ImageSize | undefined): KeptImage {
    const renderer = rendererHash();
    const tag = sha256("example", hash, renderer, String(size));
    const work: Work = { kind: "example", file, hash, ...(size !== undefined ? { size } : {}) };
    return this.kept(tag, size === undefined ? "png" : "webp", renderer, work);
  }

  /** Ends the children. A picture still being made is given up. */
  close(): void {
    this.closed = true;
    for (const c of this.children) this.drop(c);
    for (const w of this.waiting.splice(0)) w.stop(new Error("the server is closing"));
  }

  private kept(tag: string, ext: "png" | "webp", renderer: string, work: Work): KeptImage {
    const out = join(this.dir, `${tag}.${ext}`);
    const data = async () => {
      if (!existsSync(out)) {
        let made = this.making.get(tag);
        if (made === undefined) {
          made = this.make(renderer, { ...work, id: this.nextId++, out }).finally(() =>
            this.making.delete(tag),
          );
          this.making.set(tag, made);
        }
        await made;
      }
      return readFile(out);
    };
    return { tag, type: `image/${ext}`, data };
  }

  private async make(renderer: string, job: ImageJob): Promise<void> {
    mkdirSync(this.dir, { recursive: true });
    const child = await this.free(renderer);
    try {
      await new Promise<void>((resolve, reject) => {
        const settle = (then: () => void) => {
          child.process.off("message", answered);
          child.process.off("exit", ended);
          child.process.off("error", ended);
          then();
        };
        const answered = (done: ImageDone) =>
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

  /** A child nobody uses that has this renderer loaded ("" for any), once there is one. */
  private free(renderer: string): Promise<Child> {
    if (this.closed) return Promise.reject(new Error("the server is closing"));
    const fits = (c: Child) => renderer === "" || c.renderer === renderer;
    const free = [...this.children].filter((c) => !c.busy);
    const ready = free.find(fits);
    if (ready !== undefined) return Promise.resolve(this.take(ready));
    if (this.children.size >= CHILDREN) {
      const old = free[0];
      if (old === undefined) {
        return new Promise((run, stop) => this.waiting.push({ renderer, run, stop }));
      }
      this.drop(old);
    }
    return Promise.resolve(this.take(this.start()));
  }

  private start(): Child {
    const child: Child = {
      process: fork(CHILD, [], {
        env: {},
        execArgv: ["--disable-warning=ExperimentalWarning"],
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      }),
      renderer: rendererHash(),
      busy: false,
    };
    this.children.add(child);
    child.process.on("exit", () => this.children.delete(child));
    // One that cannot start also ends; without a listener the error would end the server.
    child.process.on("error", () => this.children.delete(child));
    return child;
  }

  private take(child: Child): Child {
    clearTimeout(child.idle);
    child.busy = true;
    return child;
  }

  private drop(child: Child): void {
    clearTimeout(child.idle);
    this.children.delete(child);
    child.process.kill();
  }

  private release(child: Child): void {
    child.busy = false;
    const next = this.waiting.shift();
    if (next !== undefined) {
      void this.free(next.renderer).then(next.run, next.stop);
      return;
    }
    child.idle = setTimeout(() => this.drop(child), IDLE_MS);
    child.idle.unref();
  }
}
