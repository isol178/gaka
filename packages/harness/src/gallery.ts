// The gallery page that GitHub Pages shows: every painting in config/examples, with its images
// beside it. Only DSL is in the repository; scripts/build-site.ts draws the images when it builds.
import type { Example } from "./examples.ts";
import { EXAMPLE_CATEGORIES } from "./examples-plan.ts";
import { TOKENS } from "./serve/style.ts";

const REPO_URL = "https://github.com/isol178/gaka";

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** The newest paintings first, and those of the same day by id. */
export function galleryOrder(examples: Example[]): Example[] {
  return [...examples].sort(
    (a, b) => b.paintedOn.localeCompare(a.paintedOn) || a.id.localeCompare(b.id),
  );
}

/** How long a video of a painting being made is, and how much there is to load. */
export interface GalleryVideo {
  seconds: number;
  bytes: number;
}

/**
 * How it was painted, over the picture. The browser's own player does it all, so the page still runs
 * no script; nothing of the video is loaded before it is played (preload="none").
 */
function replay(e: Example, { seconds, bytes }: GalleryVideo): string {
  const { width, height } = e.canvas;
  const size = bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;
  return `
<details>
<summary><span class="show">描く過程を見る（${Math.round(seconds)}秒、${size}）</span><span class="hide">絵に戻る</span></summary>
<video controls playsinline preload="none" width="${width}" height="${height}" poster="images/${e.id}.webp" src="videos/${e.id}.mp4" aria-label="${escapeHtml(e.title)}を描く過程"></video>
</details>`;
}

function figure(e: Example, video: GalleryVideo | undefined): string {
  const { width, height } = e.canvas;
  return `<figure style="--ratio: ${(width / height).toFixed(4)}">
<a href="images/${e.id}.png"><img src="images/${e.id}.webp" width="${width}" height="${height}" loading="lazy" alt="${escapeHtml(`${e.title}（${e.brief}）`)}"></a>${video === undefined ? "" : replay(e, video)}
<figcaption>
<h2>${escapeHtml(e.title)}</h2>
<p>${escapeHtml(e.brief)}</p>
<p class="meta">${EXAMPLE_CATEGORIES[e.category]}・${width}×${height}・反復 ${e.iterations} 回・${escapeHtml(e.paintedOn)}</p>
<p class="meta">Painter ${escapeHtml(e.models.painter)}・<a href="${REPO_URL}/blob/main/config/examples/${e.id}.json" aria-label="${escapeHtml(e.title)}の DSL">DSL</a></p>
</figcaption>
</figure>`;
}

/**
 * The page, for examples in the order given, with the videos there are by the id of their example.
 * It runs no script and loads nothing from elsewhere.
 */
export function galleryPage(
  examples: Example[],
  videos: ReadonlyMap<string, GalleryVideo> = new Map(),
): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gaka の作例</title>
<meta name="description" content="LLM が筆致 DSL で描いた絵のギャラリー">
<style>${TOKENS}
  body { margin: 0 auto; max-width: 1440px; padding: 2rem clamp(1rem, 4vw, 3rem) 4rem; }
  header { margin-bottom: 2.5rem; }
  h1 { font-size: 1.8rem; margin: 0 0 .25rem; }
  header p { margin: 0; max-width: 42rem; }
  main { display: flex; flex-wrap: wrap; gap: 2.5rem 2rem; }
  /* Widths follow the ratios, so the paintings of a row are equally tall and none is cropped. */
  figure { margin: 0; flex: var(--ratio) 1 calc(var(--ratio) * 19rem); max-width: calc(var(--ratio) * 26rem); }
  @media (max-width: 40rem) { figure { max-width: none; } }
  figure img { display: block; width: 100%; height: auto; box-shadow: var(--shadow); }
  /* The video lies on the picture, whose place stays: nothing moves when it opens. */
  figure { position: relative; }
  figure video { position: absolute; inset: 0 0 auto; width: 100%; height: auto; box-shadow: var(--shadow); }
  figure:has(details[open]) > a { visibility: hidden; }
  summary { width: fit-content; min-height: 2.75rem; display: flex; align-items: center; color: var(--accent);
    text-decoration: underline; cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  details[open] .show, details:not([open]) .hide { display: none; }
  h2 { font-size: 1.1rem; margin: .75rem 0 .1rem; }
  figcaption p { margin: 0; }
  .meta { color: var(--muted); font-size: .85rem; overflow-wrap: anywhere; }
</style>
</head>
<body>
<header>
<h1>Gaka の作例</h1>
<p>LLM が「描く → 見る → 直す」を繰り返して描いた絵です。<a href="${REPO_URL}">リポジトリ</a>にあるのは絵の描き方を書いた DSL だけで、ここの画像は DSL から描いています。絵を選ぶと、元の大きさの PNG が開きます。${videos.size > 0 ? "「描く過程を見る」を押すと、描き始めから完成までを再生できます。" : ""}</p>
</header>
<main>
${examples.map((e) => figure(e, videos.get(e.id))).join("\n")}
</main>
</body>
</html>
`;
}
