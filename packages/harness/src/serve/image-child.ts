// The process that draws and shrinks pictures for the local pages, so that the server keeps
// answering meanwhile. Node starts this file itself, without tsx or Vitest, so it may only import
// packages and files that need no more than their types stripped. It gets no environment variables.
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { renderPainting, shrinkImage } from "@gaka/renderer/node";
import { drawExample, type Example } from "../examples.ts";
import type { ImageDone, ImageJob } from "./image-job.ts";

async function picture(job: ImageJob): Promise<Buffer> {
  if (job.kind === "shrink") return shrinkImage(readFileSync(job.png), job.size, "webp");
  const text = readFileSync(job.file, "utf8");
  if (createHash("sha256").update(text).digest("hex") !== job.hash)
    throw new Error("the example changed while it was drawn");
  // Two of these processes may draw at once, so each runs half as many scripts side by side as one
  // alone would: a script that has to share the processor for long is stopped.
  const painting = await drawExample(JSON.parse(text) as Example, { parallel: 2 });
  const { png } = renderPainting(painting);
  return job.size === undefined ? png : shrinkImage(png, job.size, "webp");
}

process.on("message", async (job: ImageJob) => {
  const done: ImageDone = { id: job.id };
  try {
    // In one step, so that a reader never gets half a picture.
    const part = `${job.out}.${process.pid}.tmp`;
    writeFileSync(part, await picture(job));
    renameSync(part, job.out);
  } catch (err) {
    done.error = err instanceof Error ? err.message : String(err);
  }
  process.send?.(done);
});
// The server has gone: nobody waits for a picture any more.
process.on("disconnect", () => process.exit(0));
