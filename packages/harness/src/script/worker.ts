// The thread a script op runs in. Node starts this file itself, without tsx or Vitest, so it may
// only import packages and files that need no more than their types stripped.
import { parentPort, workerData } from "node:worker_threads";
import { prepareSandbox, type ScriptJob, type ScriptResult } from "./sandbox.ts";

const job = workerData as ScriptJob;
const run = await prepareSandbox(job.limits);
// The clock starts here, so that a slow start on a busy computer is not held against the script.
parentPort?.postMessage("ready");
let result: ScriptResult;
try {
  result = run(job);
} catch (e) {
  result = { ok: false, error: `could not be run: ${String(e).slice(0, 200)}` };
}
parentPort?.postMessage(result);
