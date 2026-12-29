// The gallery page that GitHub Pages shows: every painting in config/examples, with its images
// beside it. Only DSL is in the repository; scripts/build-site.ts draws the images when it builds.
import type { Example } from "./examples.ts";
import { EXAMPLE_CATEGORIES } from "./examples-plan.ts";

const REPO_URL = "https://github.com/isol178/gaka";

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** The newest paintings first, and those of the same day by id. */
export function galleryOrder(examples: Example[]): Example[] {
  return [...examples].sort(
    (a, b) => b.paintedOn.localeCompare(a.paintedOn) || a.id.localeCompare(b.id),
  );
}

function figure(e: Example): string {
  const { width, height } = e.canvas;
  return `<figure style="--ratio: ${(width / height).toFixed(4)}">
<a href="images/${e.id}.png"><img src="images/${e.id}.webp" width="${width}" height="${height}" loading="lazy" alt="${escapeHtml(`${e.title}（${e.brief}）`)}"></a>
<figcaption>
<h2>${escapeHtml(e.title)}</h2>
<p>${escapeHtml(e.brief)}</p>
<p class="meta">${EXAMPLE_CATEGORIES[e.category]}・${width}×${height}・反復 ${e.iterations} 回・${escapeHtml(e.paintedOn)}</p>
<p class="meta">Painter ${escapeHtml(e.models.painter)}・<a href="${REPO_URL}/blob/main/config/examples/${e.id}.json" aria-label="${escapeHtml(e.title)}の DSL">DSL</a></p>
</figcaption>
</figure>`;
}

/** The page, for examples in the order given. It runs no script and loads nothing from elsewhere. */
export function galleryPage(examples: Example[]): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gaka の作例</title>
<meta name="description" content="LLM が筆致 DSL で描いた絵のギャラリー">
<style>
  :root { color-scheme: light dark; --paper: #f6f4ef; --ink: #1f2a37; --muted: #5b6470; --accent: #8a4b14; }
  @media (prefers-color-scheme: dark) {
    :root { --paper: #191b1f; --ink: #ece8df; --muted: #a5a9b0; --accent: #e0a36a; }
  }
  body { font-family: system-ui, sans-serif; line-height: 1.6; margin: 0 auto; max-width: 1440px;
    padding: 2rem clamp(1rem, 4vw, 3rem) 4rem; background: var(--paper); color: var(--ink); }
  a { color: var(--accent); }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
  header { margin-bottom: 2.5rem; }
  h1 { font-size: 1.8rem; margin: 0 0 .25rem; }
  header p { margin: 0; max-width: 42rem; }
  main { display: flex; flex-wrap: wrap; gap: 2.5rem 2rem; }
  /* Widths follow the ratios, so the paintings of a row are equally tall and none is cropped. */
  figure { margin: 0; flex: var(--ratio) 1 calc(var(--ratio) * 19rem); max-width: calc(var(--ratio) * 26rem); }
  @media (max-width: 40rem) { figure { max-width: none; } }
  figure img { display: block; width: 100%; height: auto; box-shadow: 0 2px 12px rgb(0 0 0 / 20%); }
  h2 { font-size: 1.1rem; margin: .75rem 0 .1rem; }
  figcaption p { margin: 0; }
  .meta { color: var(--muted); font-size: .85rem; overflow-wrap: anywhere; }
</style>
</head>
<body>
<header>
<h1>Gaka の作例</h1>
<p>LLM が「描く → 見る → 直す」を繰り返して描いた絵です。<a href="${REPO_URL}">リポジトリ</a>にあるのは絵の描き方を書いた DSL だけで、ここの画像は DSL から描いています。絵を選ぶと、元の大きさの PNG が開きます。</p>
</header>
<main>
${examples.map(figure).join("\n")}
</main>
</body>
</html>
`;
}
