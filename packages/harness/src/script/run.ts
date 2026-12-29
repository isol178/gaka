import { Worker } from "node:worker_threads";
import type { Painting, ScriptOp } from "@gaka/dsl";
import type { ScriptJob, ScriptLimits, ScriptResult } from "./sandbox.ts";

export type { ScriptLimits, ScriptResult } from "./sandbox.ts";

export const SCRIPT_LIMITS: ScriptLimits = {
  wallMs: 3000,
  ticks: 2000,
  memoryMb: 64,
  stackKb: 128,
  // Told to the model in the schema of the op: change both.
  lines: 5000,
  points: 200_000,
  output: 8_000_000,
};

/** Time for the worker to start. Past it, something is wrong with the computer, not the script. */
const START_MS = 30_000;

/**
 * Runs the code of a script op and returns its lines for `drawn`. A script that fails, whatever the
 * way, gives an error to show the model; only a worker that cannot start throws.
 */
export function runScript(
  op: ScriptOp,
  canvas: Pick<Painting["canvas"], "width" | "height">,
  seed: number,
  limits: Partial<ScriptLimits> = {},
): Promise<ScriptResult> {
  const unit = Math.min(canvas.width, canvas.height);
  const size = { w: canvas.width / unit, h: canvas.height / unit };
  const job: ScriptJob = {
    code: op.code,
    anchors: Object.fromEntries(
      Object.entries(op.anchors ?? {}).map(([name, p]) => [
        name,
        { x: p.x * size.w, y: p.y * size.h },
      ]),
    ),
    canvas: size,
    seed,
    colors: op.palette.length,
    limits: { ...SCRIPT_LIMITS, ...limits },
  };
  return new Promise((resolve, reject) => {
    // No environment variables: they hold API keys, and a script needs none.
    const worker = new Worker(new URL("./worker.ts", import.meta.url), {
      workerData: job,
      env: {},
      execArgv: [],
    });
    let started = false;
    const stop = (then: () => void) => {
      clearTimeout(timer);
      worker.removeAllListeners();
      // An error after the outcome is known, such as one from being killed, changes nothing.
      worker.on("error", () => {});
      void worker.terminate().then(then);
    };
    const fail = (why: string) =>
      stop(() =>
        started
          ? resolve({ ok: false, error: `could not be run: ${why.slice(0, 200)}` })
          : reject(new Error(`the script worker did not start: ${why}`)),
      );
    let timer = setTimeout(() => fail(`no answer in ${START_MS} ms`), START_MS);
    worker.on("message", (message: "ready" | ScriptResult) => {
      if (message !== "ready") {
        stop(() => resolve(message));
        return;
      }
      started = true;
      clearTimeout(timer);
      timer = setTimeout(
        () => stop(() => resolve({ ok: false, error: "took too long and was stopped" })),
        job.limits.wallMs,
      );
    });
    worker.on("error", (e) => fail(e instanceof Error ? e.message : String(e)));
    worker.on("exit", (code) => fail(`exited with code ${code}`));
  });
}
