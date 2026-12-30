// Usage: pnpm site:build   (writes dist/site; no model calls)
// Draws every painting in config/examples and builds the gallery that GitHub Pages shows. The
// images are made here and never committed: the repository only keeps the DSL.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { contactSheet, renderPainting, shrinkImage } from "@gaka/renderer/node";
import { drawExample, loadExamples } from "../packages/harness/src/examples.ts";
import { galleryOrder, galleryPage } from "../packages/harness/src/gallery.ts";

const outdir = new URL("../dist/site/", import.meta.url);
const { examples, errors } = loadExamples();
if (errors.length > 0) {
  throw new Error(errors.map((e) => `${e.file}: ${e.error}`).join("\n"));
}

rmSync(outdir, { recursive: true, force: true });
mkdirSync(new URL("images/", outdir), { recursive: true });

const paintings = galleryOrder(examples);
const images: Buffer[] = [];
for (const example of paintings) {
  const { id } = example;
  const { png } = renderPainting(await drawExample(example));
  const webp = await shrinkImage(png, 1024, "webp");
  writeFileSync(new URL(`images/${id}.png`, outdir), png);
  writeFileSync(new URL(`images/${id}.webp`, outdir), webp);
  images.push(png);
  console.log(`drew ${id} (PNG ${kb(png)}, WebP ${kb(webp)})`);
}

// The README shows this one image, so it follows the examples without being edited.
const sheet = await contactSheet(images, { width: 1600, rowHeight: 500, gap: 16 });
writeFileSync(new URL("sheet.webp", outdir), sheet);
writeFileSync(new URL("index.html", outdir), galleryPage(paintings));
console.log(`built dist/site (${paintings.length} paintings, sheet ${kb(sheet)})`);

function kb(data: Buffer): string {
  return `${Math.round(data.length / 1024)} KB`;
}
