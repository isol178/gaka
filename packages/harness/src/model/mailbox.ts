import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type CapabilityProfile,
  type ModelAdapter,
  type ModelRequest,
  type ModelResponse,
  requestImageTokens,
} from "./types.ts";

/** Written when the run is over, so whoever answers stops waiting for another request. */
const CLOSED = "closed";

export interface MailboxOptions {
  /** The folder of the run's requests, shared by its roles. */
  dir: string;
  /** Who asks, for the one answering to show. */
  role: string;
  /** How long to wait for one reply. */
  timeoutMs?: number;
  pollMs?: number;
}

/** Prepares the folder of a run. Refuses one that was used: its old replies would be taken as new. */
export function openMailbox(dir: string): void {
  if (existsSync(dir)) {
    throw new Error(`${dir} には前の実行の依頼が残っています。別の --out を指定してください`);
  }
  mkdirSync(dir, { recursive: true });
}

export function closeMailbox(dir: string): void {
  writeFileSync(join(dir, CLOSED), "");
}

/**
 * Asks through files, for models that something outside this process runs, such as the subagents of
 * a Claude Code workflow (.claude/workflows/gaka-paint.js). Each request is a folder 001, 002, ...
 * with system.md, prompt.md, the images and request.json, which names the model that must answer. The answer goes to reply.txt, and an empty
 * file `done` says it is complete. Token counts never come back, so the usage is 0 and the run is
 * recorded as unmetered (usage.ts). Calls of a run must not overlap, as with RecordingAdapter.
 */
export class MailboxAdapter implements ModelAdapter {
  constructor(
    readonly profile: CapabilityProfile,
    private readonly opts: MailboxOptions,
  ) {}

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const dir = this.send(req);
    const { timeoutMs = 30 * 60_000, pollMs = 500 } = this.opts;
    for (let waited = 0; !existsSync(join(dir, "done")); waited += pollMs) {
      if (waited >= timeoutMs) throw new Error(`no reply in ${dir} after ${timeoutMs / 1000} s`);
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    return {
      text: readFileSync(join(dir, "reply.txt"), "utf8"),
      stopReason: "end",
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        imageTokens: requestImageTokens(this.profile, req),
      },
    };
  }

  /** Writes the request under another name first, so it is never seen half written. */
  private send(req: ModelRequest): string {
    const { dir, role } = this.opts;
    const count = readdirSync(dir).filter((f) => /^\d+$/.test(f)).length;
    const path = join(dir, String(count + 1).padStart(3, "0"));
    const draft = `${path}.draft`;
    mkdirSync(draft);
    const images = (req.images ?? []).map((im, i) => {
      const file = `image-${i + 1}.png`;
      writeFileSync(join(draft, file), im.png);
      return { file, label: im.label };
    });
    writeFileSync(join(draft, "system.md"), req.system);
    writeFileSync(join(draft, "prompt.md"), req.prompt);
    writeFileSync(
      join(draft, "request.json"),
      `${JSON.stringify({ role, model: this.profile.model, images }, null, 2)}\n`,
    );
    renameSync(draft, path);
    return path;
  }
}
