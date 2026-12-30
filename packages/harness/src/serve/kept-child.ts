// The process that makes files for the local pages (small pictures, drawn examples, the parts of a
// record), so that the server keeps answering meanwhile. Node starts this file itself, without tsx or
// Vitest, so it may only import packages and files that need no more than their types stripped. It gets
// no environment variables.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Painting } from "@gaka/dsl";
import { renderPainting, shrinkImage } from "@gaka/renderer/node";
import { drawExample, type Example } from "../examples.ts";
import type { KeptDone, KeptJob } from "./kept-job.ts";
import { headJson, recordJson } from "./run-head.ts";

async function made(job: KeptJob): Promise<Buffer | string> {
  if (job.kind === "head") return headJson(JSON.parse(readFileSync(job.file, "utf8")));
  if (job.kind === "record") return recordJson(JSON.parse(readFileSync(job.file, "utf8")));
  if (job.kind === "shrink") return shrinkImage(readFileSync(job.png), job.size, "webp");
  if (job.kind === "painting") return JSON.stringify(await drawn(job));
  let painting: Painting;
  if (existsSync(job.lines)) painting = JSON.parse(readFileSync(job.lines, "utf8"));
  else {
    painting = await drawn(job);
    write(job.lines, JSON.stringify(painting));
  }
  const { png } = renderPainting(painting);
  return job.size === undefined ? png : shrinkImage(png, job.size, "webp");
}

/** The painting of a worked example with the lines of its scripts, computed again. */
async function drawn(job: { file: string; hash: string }): Promise<Painting> {
  const text = readFileSync(job.file, "utf8");
  if (createHash("sha256").update(text).digest("hex") !== job.hash)
    throw new Error("the example changed while it was drawn");
  // Two of these processes may draw at once, so each runs half as many scripts side by side as one
  // alone would: a script that has to share the processor for long is stopped.
  return drawExample(JSON.parse(text) as Example, { parallel: 2 });
}

/** In one step, so that a reader never gets half a file. */
function write(out: string, data: Buffer | string): void {
  const part = `${out}.${process.pid}.tmp`;
  writeFileSync(part, data);
  renameSync(part, out);
}

process.on("message", async (job: KeptJob) => {
  const done: KeptDone = { id: job.id };
  try {
    write(job.out, await made(job));
  } catch (err) {
    done.error = err instanceof Error ? err.message : String(err);
  }
  process.send?.(done);
});
// The server has gone: nobody waits for a file any more.
process.on("disconnect", () => process.exit(0));
