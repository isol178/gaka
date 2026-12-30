// Usage: pnpm site:build   (writes dist/site; no model calls)
// Draws every painting in config/examples and builds the gallery that GitHub Pages shows, with a
// video of how each was painted (docs/plans/web-ui-refresh.md, P9). The images and the videos are
// made here and never committed: the repository only keeps the DSL.
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { contactSheet, renderPainting, shrinkImage } from "@gaka/renderer/node";
import { drawVersions, loadExamples } from "../packages/harness/src/examples.ts";
import { videoSize } from "../packages/harness/src/export-plan.ts";
import { type GalleryVideo, galleryOrder, galleryPage } from "../packages/harness/src/gallery.ts";
import { hasFfmpeg, planVideo, writeVideo } from "../packages/harness/src/video.ts";

const outdir = new URL("../dist/site/", import.meta.url);
const { examples, errors } = loadExamples();
if (errors.length > 0) {
  throw new Error(errors.map((e) => `${e.file}: ${e.error}`).join("\n"));
}

// What is published has its videos. On a computer without ffmpeg the rest can still be looked at.
const withVideos = hasFfmpeg();
if (!withVideos) {
  if (process.env.CI !== undefined) throw new Error("ffmpeg is needed for the videos");
  console.log("no ffmpeg here, so the gallery is built without videos");
}

rmSync(outdir, { recursive: true, force: true });
mkdirSync(new URL("images/", outdir), { recursive: true });
mkdirSync(new URL("videos/", outdir), { recursive: true });

const paintings = galleryOrder(examples);
const images: Buffer[] = [];
const videos = new Map<string, GalleryVideo>();
for (const example of paintings) {
  const { id } = example;
  const versions = await drawVersions(example);
  const finished = versions.at(-1);
  if (finished === undefined) throw new Error(`${id} has no painting`);
  const { png } = renderPainting(finished);
  const webp = await shrinkImage(png, 1024, "webp");
  writeFileSync(new URL(`images/${id}.png`, outdir), png);
  writeFileSync(new URL(`images/${id}.webp`, outdir), webp);
  images.push(png);
  console.log(`drew ${id} (PNG ${kb(png.length)}, WebP ${kb(webp.length)})`);
  if (!withVideos) continue;
  const plan = planVideo(versions);
  const out = fileURLToPath(new URL(`videos/${id}.mp4`, outdir));
  await writeVideo(plan, { format: "mp4", size: videoSize(finished.canvas), out });
  const bytes = statSync(out).size;
  videos.set(id, { seconds: plan.seconds, bytes });
  console.log(`  made its video (${plan.seconds.toFixed(1)} s, ${kb(bytes)})`);
}

// The README shows this one image, so it follows the examples without being edited.
const sheet = await contactSheet(images, { width: 1600, rowHeight: 500, gap: 16 });
writeFileSync(new URL("sheet.webp", outdir), sheet);
writeFileSync(new URL("index.html", outdir), galleryPage(paintings, videos));
const total = [...videos.values()].reduce((n, v) => n + v.bytes, 0);
console.log(
  `built dist/site (${paintings.length} paintings, sheet ${kb(sheet.length)}, ${videos.size} videos ${kb(total)})`,
);

function kb(bytes: number): string {
  return `${Math.round(bytes / 1024)} KB`;
}
