// Usage: pnpm screens [--out dist/screens]   (no model calls; needs Chromium: see docs/development.md)
// Opens every page of gaka serve in a browser with made-up runs, keeps a picture of each at three
// widths in light and dark, and checks what a picture alone does not show: that nothing is wider
// than the window, that the focus moves to the heading of a new page, and that the keyboard is
// enough (docs/plans/web-ui-refresh.md, P4). It also follows a run as it is painted (P6). The pictures are to look at; they decide nothing (D9).
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Painting } from "@gaka/dsl";
import { renderPainting } from "@gaka/renderer/node";
import { type Browser, chromium, type Page } from "playwright";
import { drawExample, type Example, loadExamples } from "../packages/harness/src/examples.ts";
import { galleryOrder, galleryPage } from "../packages/harness/src/gallery.ts";
import {
  hasFfmpeg,
  type IterationRecord,
  type Progress,
  type SessionRecord,
  startWatchServer,
} from "../packages/harness/src/index.ts";
import { recordText } from "../packages/harness/src/json.ts";
import type { ActivePaint } from "../packages/harness/src/serve/paint-runs.ts";
import { makeRuns } from "./made-runs.ts";

const { values } = parseArgs({
  options: {
    out: { type: "string", default: "dist/screens" },
    /** Runs in the history that is timed until its first picture shows; 0 leaves that out. */
    runs: { type: "string", default: "200" },
  },
});
const out = values.out;

const WIDTHS = [390, 1024, 1440];
/** Only checked, not kept: the narrowest screen the pages are for. */
const NARROWEST = 360;
const SCHEMES = ["light", "dark"] as const;

// ---- Made-up runs ----

const iter = (n: number) => `iter-${String(n).padStart(2, "0")}`;
const FINISHED = "20261228-101500-fox";
const BRANCHED = "20261228-143000-fox-branch";
const RUNNING = "20261230-090000-lighthouse";
const LONG = "20261227-180000-a-run-folder-with-a-name-that-is-much-longer-than-the-others";

const priced = (profile: string) => ({
  profile,
  model: profile,
  pricing: { inputPerMTok: 4, outputPerMTok: 20 },
});
const unpriced = (profile: string) => ({
  profile,
  model: profile,
  pricing: { inputPerMTok: 0, outputPerMTok: 0 },
  unmetered: true as const,
});

interface Made {
  name: string;
  example: Example;
  painting: Painting;
  scores: number[];
  planner?: boolean;
  workflow?: boolean;
  parent?: SessionRecord["parent"];
  brief?: string;
  /** Still painting: no session.json, and a progress.json of this process. */
  running?: boolean;
  at: Date;
}

/** Version `v` of `of`: a painting that gained its upper layers one version after another. */
function versionOf(p: Painting, v: number, of: number): Painting {
  const layers = p.layers.slice(0, Math.max(1, Math.ceil((p.layers.length * v) / of)));
  return { ...p, layers: layers as unknown as Painting["layers"] };
}

function writeRun(dir: string, m: Made): void {
  const run = join(dir, m.name);
  mkdirSync(run);
  const profile = m.workflow ? unpriced : priced;
  const role = profile(m.workflow ? "claude-workflow" : "example-large");
  const models = {
    ...(m.planner ? { planner: role } : {}),
    painter: role,
    critic: profile(m.workflow ? "claude-workflow" : "example-small"),
  };
  const usage = { inputTokens: 6200, outputTokens: 15_400, imageTokens: 900 };
  const none = { inputTokens: 0, outputTokens: 0, imageTokens: 0 };
  const brief = m.brief ?? m.example.brief;
  const count = m.scores.length;
  const top = m.painting.layers.at(-1)?.id ?? "";
  const plan = {
    composition: "地平線を上から3分の1に置き、主役を右寄りに大きく描く",
    focus: { what: "主役の顔", x: 0.62, y: 0.55 },
    gaze: ["主役の顔", "背中の輪郭", "遠くの空"],
    palette: ["#1f3a5f", "#e8d9c0", "#c2571a", "#f4f1ea"],
    layers: m.painting.layers
      .slice(0, 5)
      .map((l) => ({ id: l.id, intent: "奥から手前へ重ねて、距離を出す" })),
    doneWhen: ["主役がひと目で分かる", "光の向きがそろっている"],
  };
  const iterations = m.scores.map(
    (score, i): IterationRecord => ({
      index: i + 1,
      painting: versionOf(m.painting, i + 1, count),
      painterAttempts: 1,
      criticAttempts: 1,
      rejected: [],
      pixelHash: "",
      metrics: {},
      imagesShown: [],
      imagesDropped: [],
      critique: {
        score,
        done: false,
        fixes: [
          { layer: top, instruction: "手前の明るい部分を減らし、主役より目立たないようにする" },
          { layer: m.painting.layers[0]?.id ?? "", instruction: "空の上のほうを少し暗くする" },
        ],
      } as IterationRecord["critique"],
      ...(i === 0
        ? {}
        : {
            comparison: {
              verdict: score >= (m.scores[i - 1] ?? 0) ? "better" : "worse",
              votes: [],
            },
          }),
    }),
  );
  const write = (file: string, data: string | Buffer) => {
    writeFileSync(join(run, file), data);
    utimesSync(join(run, file), m.at, m.at);
  };
  for (const it of iterations) {
    write(`${iter(it.index)}.json`, recordText(it));
    write(`${iter(it.index)}.png`, renderPainting(it.painting).png);
  }
  const phase = m.running ? "critiquing" : "max_iterations";
  const progress: Progress = {
    runId: m.name,
    brief,
    phase,
    iteration: count,
    maxIterations: m.running ? 5 : count,
    scores: m.scores,
    changed: [top],
    ...(count > 0 ? { lastIterationImage: `${iter(count)}.png` } : {}),
    ...(m.planner ? { plan } : {}),
    ...(m.parent !== undefined ? { parent: m.parent } : {}),
    models,
    calls: [
      { role: "painter", purpose: "paint", iteration: 1, attempt: 1, usage },
      { role: "critic", purpose: "critique", iteration: 1, attempt: 1, usage },
    ] as NonNullable<Progress["calls"]>,
    ...(m.workflow ? {} : { spentUsd: 0.82, budgetUsd: 3 }),
    composition: {
      iteration: count,
      path: [
        { what: "主役の顔", x: 0.62, y: 0.55 },
        { what: "遠くの空", x: 0.3, y: 0.2 },
      ],
    } as NonNullable<Progress["composition"]>,
    ...(m.running ? { pid: process.pid, phaseSince: m.at.toISOString() } : {}),
  };
  if (m.running) {
    const latest = iterations.at(-1);
    if (latest !== undefined) {
      const { painting, index } = latest;
      write("latest.json", recordText({ iteration: index, changed: [top], painting }));
      write("latest.png", renderPainting(painting).png);
    }
  } else {
    const record: SessionRecord = {
      brief,
      observation: "B",
      status: "max_iterations",
      ...(m.planner ? { plan } : {}),
      plannerAttempts: m.planner ? 1 : 0,
      iterations,
      usage: { planner: m.planner ? usage : none, painter: usage, critic: usage },
      models,
      ...(m.parent !== undefined ? { parent: m.parent } : {}),
      finalPainting: m.painting,
      finalScore: m.scores.at(-1) ?? 0,
    };
    write("session.json", recordText(record));
  }
  write("progress.json", `${JSON.stringify(progress)}\n`);
  utimesSync(run, m.at, m.at);
}

async function writeRuns(dir: string): Promise<void> {
  const { examples } = loadExamples();
  const drawn = new Map<string, Painting>();
  const named = async (id: string) => {
    const example = examples.find((e) => e.id === id) ?? examples[0];
    if (example === undefined) throw new Error("config/examples is empty");
    const painting = drawn.get(example.id) ?? (await drawExample(example));
    drawn.set(example.id, painting);
    return { example, painting };
  };
  const day = (n: number) => new Date(Date.UTC(2026, 11, n, 3));
  const fox = await named("fox-in-snow");
  writeRun(dir, { name: FINISHED, ...fox, scores: [5.5, 7, 6.5], planner: true, at: day(28) });
  const parent = { run: join(dir, FINISHED), iteration: 2 };
  writeRun(dir, { name: BRANCHED, ...fox, scores: [7.5, 8], parent, at: day(29) });
  writeRun(dir, {
    name: LONG,
    ...(await named("lemons-and-jug")),
    brief:
      "窓辺の白い水差しと3つのレモン。朝の光が左から差し、テーブルの布に長い影が落ちる。背景は静かな灰色の壁で、筆の跡が見えるくらい厚く塗る",
    scores: [8],
    workflow: true,
    at: day(27),
  });
  let n = 26;
  for (const id of ["seigaiha", "cherry-blossoms-and-bridge", "rainy-night-street"])
    writeRun(dir, {
      name: `202612${n}-120000-${id}`,
      ...(await named(id)),
      scores: [7],
      workflow: n % 2 === 0,
      at: day(n--),
    });
  // Stopped before its first picture.
  const stopped = join(dir, "20261222-120000-stopped");
  mkdirSync(stopped);
  writeFileSync(
    join(stopped, "progress.json"),
    JSON.stringify({ brief: "霧の中の古い時計台", phase: "error", iteration: 0, scores: [] }),
  );
  utimesSync(stopped, day(22), day(22));
  writeRun(dir, {
    name: RUNNING,
    ...(await named("lighthouse-in-storm")),
    scores: [6, 5],
    planner: true,
    running: true,
    at: new Date(),
  });
}

// ---- The pages ----

const question = (q: NonNullable<ActivePaint["question"]>, log: string[] = []): ActivePaint => ({
  run: RUNNING,
  startedAt: new Date(0).toISOString(),
  question: q,
  log,
});

const PLAN_QUESTION = question(
  {
    id: 1,
    kind: "plan",
    plan: {
      composition: "灯台を右の岬に置き、左から嵐の雲が迫る",
      focus: { what: "灯台の明かり", x: 0.7, y: 0.3 },
      gaze: ["灯台の明かり", "砕ける波", "遠くの夕焼け"],
      palette: ["#1f2c3d", "#54677a", "#e2a15b", "#f0ead8"],
      layers: [
        { id: "sky", intent: "左ほど暗い嵐の空" },
        { id: "sea", intent: "うねりの大きい海" },
        { id: "lighthouse", intent: "右の岬に立つ白い灯台" },
      ],
      doneWhen: ["明かりが画面でいちばん明るい", "波が岬に向かっている"],
    },
    round: { round: 1, revisionsLeft: 2 },
  },
  ["Claude Code で次を実行してください: /gaka-paint /tmp/gaka/runs/20261230-090000/mailbox"],
);
const VERSION_QUESTION = question({
  id: 2,
  kind: "version",
  question: {
    purpose: "revise",
    iteration: 2,
    base: 1,
    reasons: ["波が灯台より明るく、明かりが目立たない"],
    versions: [
      { index: 1, score: 6 },
      { index: 2, score: 5 },
    ],
    planner: true,
  },
});

interface Screen {
  name: string;
  /** What the page is, for the list of pictures. */
  title: string;
  /** From the server's root; the pages of the app are told apart by the hash. */
  path: string;
  /** What the run started from the pages is doing. */
  active?: ActivePaint;
  /** Shown once the page is ready. */
  ready: string;
  prepare?: (page: Page) => Promise<void>;
}

const runPath = (run: string) => `/app/#/runs/${run}`;
/** With script ops and text left out: the page has to get their lines from the server. */
const EXAMPLE = "/app/#/examples/lighthouse-in-storm";

/** Puts a replay that has begun at two thirds of the picture, where it stays. */
async function stopReplay(page: Page): Promise<void> {
  const position = page.getByLabel("再生の位置");
  // The first time, the server has to run the scripts of the example, while it draws the others too.
  await position.waitFor({ timeout: 120_000 });
  await page.waitForFunction(
    () => Number(document.querySelector<HTMLInputElement>(".player input")?.value) > 0,
  );
  await position.evaluate((e) => {
    const input = e as HTMLInputElement;
    input.value = String(Math.round((Number(input.max) * 2) / 3));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.getByRole("button", { name: "再生", exact: true }).waitFor();
}

const enlargedBy = (page: Page) => page.locator(".enlarged .meta").textContent();

const SCREENS: Screen[] = [
  { name: "history", title: "履歴", path: "/app/", ready: ".run" },
  {
    name: "history-picked",
    title: "履歴（2件を選んだ後）",
    path: "/app/",
    ready: ".run",
    prepare: async (page) => {
      for (const i of [1, 2]) await page.locator(".run input[type=checkbox]").nth(i).check();
    },
  },
  { name: "atelier", title: "アトリエ（終わった実行）", path: runPath(FINISHED), ready: "h1" },
  {
    name: "atelier-export",
    title: "アトリエ（書き出し）",
    path: `${runPath(BRANCHED)}/export`,
    ready: ".export img",
  },
  {
    name: "atelier-export-video",
    title: "アトリエ（動画の書き出し）",
    path: `${runPath(FINISHED)}/export`,
    ready: ".export",
    prepare: async (page) => {
      await page.locator(".export").getByLabel("MP4").check();
      await page.getByText("できあがる動画").or(page.getByText("brew install")).waitFor();
    },
  },
  {
    name: "atelier-blind",
    title: "アトリエ（2つの版を比べる）",
    path: runPath(FINISHED),
    ready: "h1",
    prepare: (page) => page.getByRole("button", { name: "比べ始める" }).click(),
  },
  {
    name: "atelier-replay",
    title: "アトリエ（描く様子を途中で止めたところ）",
    path: runPath(FINISHED),
    ready: ".enlarge",
    prepare: async (page) => {
      await page.getByRole("button", { name: "描く様子を再生" }).click();
      await stopReplay(page);
    },
  },
  {
    name: "atelier-enlarged",
    title: "アトリエ（拡大した絵）",
    path: runPath(FINISHED),
    ready: ".enlarge",
    prepare: async (page) => {
      await page.getByRole("button", { name: "拡大する", exact: true }).click();
      for (let n = 0; n < 3; n++)
        await page.getByRole("button", { name: "拡大", exact: true }).click();
      expect((await enlargedBy(page)) === "338%", "the button does not enlarge the picture");
    },
  },
  {
    name: "atelier-running",
    title: "アトリエ（実行中）",
    path: runPath(RUNNING),
    ready: ".with-marks:not([hidden]) canvas",
  },
  {
    name: "atelier-gaze",
    title: "アトリエ（視線の順を重ねたところ。gaka watch で開く画面）",
    path: "/app/#/latest",
    ready: ".with-marks:not([hidden]) canvas",
    prepare: async (page) => {
      await page.getByLabel("視線の順を絵に重ねる").check();
      await page.locator(".marks span").nth(1).waitFor();
    },
  },
  {
    name: "atelier-plan",
    title: "アトリエ（計画の確認）",
    path: runPath(RUNNING),
    active: PLAN_QUESTION,
    ready: ".question",
  },
  {
    name: "atelier-version",
    title: "アトリエ（版を選ぶ質問）",
    path: runPath(RUNNING),
    active: VERSION_QUESTION,
    ready: ".question",
    prepare: async (page) => {
      // Every version to choose from comes with its picture.
      const shown = await page
        .locator(".choices img")
        .evaluateAll((all) =>
          Promise.all(all.map((i) => (i as HTMLImageElement).decode().then(() => true))),
        );
      expect(shown.length === 2, `${shown.length} of 2 versions to choose from have a picture`);
      await page.getByRole("button", { name: "止める…" }).click();
    },
  },
  {
    name: "compare",
    title: "2件の比較",
    path: `/app/#/compare/${FINISHED}/${BRANCHED}`,
    ready: ".differences",
    prepare: async (page) => {
      // Where only one fits, the other takes its place at the press of a button.
      const other = page.getByRole("button", { name: "2枚目", exact: true });
      if (!(await other.isVisible())) return;
      const shown = page.locator(".side-by-side > article:visible img");
      const first = await shown.boundingBox();
      await other.click();
      const second = await shown.boundingBox();
      expect(
        first !== null && first.x === second?.x && first.y === second.y,
        "the second picture is not where the first one was",
      );
    },
  },
  { name: "examples", title: "作例", path: "/app/#/examples", ready: ".examples li" },
  { name: "example", title: "作例の詳細", path: EXAMPLE, ready: ".enlarge" },
  {
    name: "example-replay",
    title: "作例の詳細（描く様子を途中で止めたところ）",
    path: EXAMPLE,
    ready: ".enlarge",
    prepare: async (page) => {
      await page.getByRole("button", { name: "描く様子を再生" }).click();
      await stopReplay(page);
    },
  },
  {
    name: "example-command",
    title: "作例の詳細（ターミナル用のコマンド）",
    path: EXAMPLE,
    ready: ".enlarge",
    prepare: (page) => page.getByText("ターミナル用のコマンドを見る").click(),
  },
  { name: "start", title: "描き始める", path: "/app/#/start", ready: "form" },
  {
    name: "start-example",
    title: "描き始める（作例から、詳細設定も開く）",
    path: "/app/#/start/example/lemons-and-jug",
    ready: "form",
    prepare: (page) => page.getByText("詳細設定").click(),
  },
  {
    name: "start-from",
    title: "この版から描き直す",
    path: `/app/#/start/from/${FINISHED}/2`,
    ready: "form img",
  },
  {
    name: "lost",
    title: "サーバーに接続できないとき",
    path: "/app/",
    ready: ".run",
    prepare: async (page) => {
      await page.route("**/api/**", (route) => route.abort());
      await page.locator(".lost").waitFor({ timeout: 15_000 });
    },
  },
  { name: "gallery", title: "公開中のギャラリー", path: "/gallery", ready: "figure img" },
  {
    name: "gallery-video",
    title: "公開中のギャラリー（描く過程）",
    path: "/gallery",
    ready: "figure img",
    prepare: (page) => page.locator("summary").first().click(),
  },
];

/** Answers what must not reach the server, or that it does not have. */
async function answerRoutes(page: Page, url: string, active: ActivePaint | undefined) {
  await page.route("**/api/paint", (route) =>
    route.request().method() === "GET" && active !== undefined
      ? route.fulfill({ json: { active } })
      : route.request().method() === "GET"
        ? route.continue()
        : route.abort(),
  );
  await page.route("**/gallery", (route) => {
    const examples = galleryOrder(loadExamples().examples);
    // The videos themselves are made by site:build; here only what surrounds them is looked at.
    const videos = new Map(examples.map((e) => [e.id, { seconds: 12, bytes: 300_000 }]));
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: galleryPage(examples, videos),
    });
  });
  await page.route("**/images/*.webp", async (route) => {
    const id = route.request().url().split("/").at(-1)?.replace(".webp", "");
    await route.fulfill({
      response: await route.fetch({ url: new URL(`/api/examples/${id}/image?size=768`, url).href }),
    });
  });
}

/** Waits until every picture of the page is there, also those further down. */
async function pictures(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const all = [...document.images];
    for (const img of all) img.loading = "eager";
    await Promise.all(all.map((img) => img.decode().catch(() => undefined)));
  });
}

/** The elements that stick out of the window, leaving out what scrolls in a box of its own. */
function stickingOut(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth <= width) return [];
    const boxed = (e: Element): boolean => {
      for (let p = e.parentElement; p !== null && p !== document.body; p = p.parentElement)
        if (getComputedStyle(p).overflowX !== "visible") return true;
      return false;
    };
    const names = [...document.querySelectorAll("body *")]
      .filter((e) => e.getBoundingClientRect().right > width + 1 && !boxed(e))
      .map((e) => `${e.tagName.toLowerCase()}${e.className ? `.${e.className}` : ""}`);
    return names.length > 0 ? [...new Set(names)].slice(0, 5) : ["(the page itself)"];
  });
}

const problems: string[] = [];
const expect = (ok: boolean, what: string) => {
  if (!ok) problems.push(what);
};

async function open(
  browser: Browser,
  url: string,
  s: Screen,
  width: number,
  scheme: "light" | "dark",
) {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    colorScheme: scheme,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
  });
  // tsx wraps the functions sent to the page in a helper that only exists in Node.
  await context.addInitScript("globalThis.__name = (f) => f");
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (err) => problems.push(`${s.name}: ${err.message}`));
  await answerRoutes(page, url, s.active);
  await page.goto(new URL(s.path, url).href);
  await page.locator(s.ready).first().waitFor();
  await s.prepare?.(page);
  await pictures(page);
  return { page, close: () => context.close() };
}

/** Checks one page at one width, and keeps its picture. */
async function take(
  browser: Browser,
  url: string,
  s: Screen,
  width: number,
  scheme: "light" | "dark",
): Promise<void> {
  const { page, close } = await open(browser, url, s, width, scheme);
  const wide = await stickingOut(page);
  expect(wide.length === 0, `${s.name} is wider than ${width}px: ${wide.join(", ")}`);
  if (width !== NARROWEST)
    await page.screenshot({
      path: join(out, `${s.name}-${width}-${scheme}.jpg`),
      type: "jpeg",
      quality: 80,
      fullPage: true,
      animations: "disabled",
    });
  await close();
}

/** Does `work` for every item, at most `atOnce` at a time. */
async function each<T>(items: T[], atOnce: number, work: (item: T) => Promise<void>) {
  const rest = [...items];
  const next = async () => {
    for (let item = rest.shift(); item !== undefined; item = rest.shift()) await work(item);
  };
  await Promise.all(Array.from({ length: atOnce }, next));
}

/** The name and the text of what has the focus. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const e = document.activeElement;
    return e === null ? "" : `${e.tagName} ${(e.textContent ?? "").trim()}`;
  });

/** Presses Tab until what has the focus matches, as a person without a mouse would. */
async function tabTo(page: Page, what: RegExp): Promise<boolean> {
  const passed = new Set<string>();
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press("Tab");
    const now = await focused(page);
    if (what.test(now)) return true;
    passed.add(now.slice(0, 30));
  }
  console.log(`Tab looks for ${what} and only finds: ${[...passed].join(" | ")}`);
  return false;
}

/** How far what is on the page's canvas is from a picture of the server, of 255. */
const apart = (page: Page, picture: string) =>
  page.evaluate(async (src) => {
    const canvas = document.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return Number.NaN;
    const image = new Image();
    image.src = src;
    await image.decode();
    const other = document.createElement("canvas");
    other.width = canvas.width;
    other.height = canvas.height;
    const its = other.getContext("2d");
    its?.drawImage(image, 0, 0);
    const a = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const b = its?.getImageData(0, 0, canvas.width, canvas.height).data ?? a;
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    return sum / a.length;
  }, picture);

async function checkKeyboard(browser: Browser, url: string): Promise<void> {
  const history = SCREENS[0] as Screen;
  const { page, close } = await open(browser, url, history, 1024, "light");
  const heading = async (text: string) => {
    await page.getByRole("heading", { level: 1, name: text }).waitFor();
    await page.waitForTimeout(100);
    const now = await focused(page);
    expect(now === `H1 ${text}`, `after moving to "${text}" the focus is on: ${now}`);
  };
  const press = async (what: RegExp, key = "Enter") => {
    const found = await tabTo(page, what);
    expect(found, `Tab does not reach ${what}`);
    if (found) await page.keyboard.press(key);
    return found;
  };
  // Two runs side by side.
  for (const i of [0, 1]) {
    await page.locator(".run a").nth(0).focus();
    const boxes = page.locator(".run input[type=checkbox]");
    for (let n = 0; n < 40; n++) {
      await page.keyboard.press("Tab");
      if (await boxes.nth(i).evaluate((b) => b === document.activeElement)) break;
    }
    await page.keyboard.press("Space");
    expect(await boxes.nth(i).isChecked(), `the keyboard cannot pick run ${i + 1} to compare`);
  }
  await page.locator(".home").focus();
  if (await press(/^A 並べて比べる/)) {
    await heading("2件の比較");
    await page.goBack();
    await page.locator(".tray").waitFor();
    expect((await page.locator(".tray li").count()) === 2, "going back loses the chosen runs");
  }
  // Back from a run far down in a filtered list: the filter and the place are as they were.
  await page.setViewportSize({ width: 390, height: 500 });
  await page.getByRole("button", { name: "2件とも外す" }).click();
  await page.locator(".filters input").fill("の");
  // Its picture: the other link of a run, 書き出す, leads down to the form for that.
  const last = page.locator(".wall .run").last().locator("a").first();
  await last.scrollIntoViewIfNeeded();
  // Where it is in the window, not how far the page is scrolled: that is what a person sees.
  const top = async () => (await last.boundingBox())?.y ?? Number.NaN;
  // A click scrolls the middle of a tall picture into view first; hovering does so before it is read.
  await last.hover();
  const [before, down] = [await top(), await page.evaluate(() => scrollY)];
  await last.click();
  await page.locator(".atelier").waitFor();
  expect((await page.evaluate(() => scrollY)) === 0, "a new page does not begin at its top");
  await page.goBack();
  await page.locator(".wall .run").first().waitFor();
  await page.waitForTimeout(200);
  const after = await top();
  expect(
    down > 0 && Math.abs(before - after) < 2,
    `going back shows the run at ${after}px of the window, not at ${before}px`,
  );
  const kept = await page.locator(".filters input").inputValue();
  expect(kept === "の", `going back filters by "${kept}"`);
  await page.setViewportSize({ width: 1024, height: 900 });
  // The start screen, up to the button that would start a run.
  await page.locator(".home").focus();
  if (await press(/^A 描き始める/)) {
    await heading("描き始める");
    expect(await tabTo(page, /^TEXTAREA/), "Tab does not reach the brief");
    await page.keyboard.type("夜明けの静かな山の湖");
    expect((await page.locator("form textarea").inputValue()) !== "", "the brief takes no keys");
    for (const label of ["Painter", "Critic"]) {
      const select = page.locator(".field", { hasText: new RegExp(`^${label}`) }).locator("select");
      const usable = select.locator("option:not([disabled])").nth(1);
      // The property: an option whose text is its value may come without the attribute.
      await select.selectOption(await usable.evaluate((o) => (o as HTMLOptionElement).value));
    }
    expect(await tabTo(page, /^BUTTON 描き始める/), "Tab does not reach the button that starts");
  }
  // A version in the atelier.
  await page.goto(new URL(runPath(FINISHED), url).href);
  await page.locator(".version").first().waitFor();
  await page.locator(".home").focus();
  if (await press(/^BUTTON 反復 1/))
    expect(
      (await page.locator(".version").first().getAttribute("aria-pressed")) === "true",
      "Enter does not choose a version",
    );
  // Its picture, enlarged and moved with keys, and closed again.
  if (await press(/^BUTTON 拡大する$/)) {
    await page.locator(".stage img").evaluate((img) => (img as HTMLImageElement).decode());
    await page.keyboard.press("+");
    await page.keyboard.press("ArrowRight");
    expect((await enlargedBy(page)) === "150%", "+ does not enlarge the picture");
    await page.keyboard.press("Escape");
    await page.locator(".enlarged").waitFor({ state: "detached" });
    const now = await focused(page);
    expect(now === "BUTTON 拡大する", `after closing the enlarged picture the focus is on: ${now}`);
  }
  // From the examples to one of them, and its replay from the first op to the last.
  await page.locator(".home").focus();
  if (await press(/^A 作例$/)) {
    await heading("お題の作例");
    if (await press(/^A 嵐/)) {
      await page.locator(".example .enlarge").waitFor();
      if (await press(/^BUTTON 描く様子を再生/)) {
        const position = page.getByLabel("再生の位置");
        await position.waitFor();
        const now = await focused(page);
        expect(now === "BUTTON 止める", `when the replay starts the focus is on: ${now}`);
        await page.keyboard.press("Enter");
        await page.getByRole("button", { name: "再生", exact: true }).waitFor();
        await position.focus();
        await page.keyboard.press("End");
        await page.getByRole("button", { name: "もう一度再生" }).waitFor();
        const away = await apart(page, "/api/examples/lighthouse-in-storm/image");
        expect(away < 2, `the replay ends ${away.toFixed(2)} of 255 away from the picture`);
      }
    }
  }
  await close();
}

/** What the first look at an atelier on a phone holds, and that its line of the state stays (P7). */
async function checkPhone(browser: Browser, url: string): Promise<void> {
  const screen = (name: string) => SCREENS.find((s) => s.name === name) as Screen;
  const height = 844;
  const box = async (page: Page, selector: string) => {
    const b = await page.locator(selector).first().boundingBox();
    if (b === null) throw new Error(`${selector} is not shown`);
    return { top: Math.round(b.y), bottom: Math.round(b.y + b.height) };
  };
  for (const [name, picture] of [
    ["atelier", ".enlarge img"],
    ["atelier-running", ".with-marks canvas"],
    ["atelier-version", ".with-marks canvas"],
  ] as const) {
    // As it opens, before anything is pressed.
    const { prepare: _, ...asOpened } = screen(name);
    const { page, close } = await open(browser, url, asOpened, 390, "light");
    const [bar, shown] = [await box(page, ".bar"), await box(page, picture)];
    expect(bar.bottom <= shown.top, `${name}: the state is not above the picture`);
    expect(shown.bottom <= height, `${name}: the picture ends at ${shown.bottom} of ${height}px`);
    if (asOpened.active !== undefined) {
      const [figure, question] = [await box(page, "figure.picture"), await box(page, ".question")];
      expect(question.top - figure.bottom < 60, `${name}: the question is not below the picture`);
      expect(question.top < height, `${name}: the question begins at ${question.top}px`);
      await page.getByRole("button", { name: "質問へ" }).click();
      const [line, title] = [await box(page, ".bar"), await box(page, "#question-title")];
      expect(
        title.top >= line.bottom && title.top < height / 2,
        `${name}: 質問へ leads to ${title.top}px`,
      );
    }
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(100);
    const after = await box(page, ".bar");
    expect(after.top === 0, `${name}: scrolled down, the state is at ${after.top}px`);
    await close();
  }
}

/** On a wide window the picture stays in view beside its controls, and never lies over the records. */
async function checkWide(browser: Browser, url: string): Promise<void> {
  for (const name of ["atelier", "atelier-running"]) {
    const screen = SCREENS.find((s) => s.name === name) as Screen;
    const { page, close } = await open(browser, url, screen, 1440, "light");
    // Every way down the page, as a person scrolls it.
    const found = await page.evaluate(async () => {
      const rect = (selector: string) =>
        (document.querySelector(selector) as Element).getBoundingClientRect();
      let covered = 0;
      let stayed = false;
      for (let y = 0; y <= document.body.scrollHeight; y += 100) {
        scrollTo(0, y);
        await new Promise((done) => requestAnimationFrame(done));
        const [picture, records] = [rect("figure.picture"), rect(".roles")];
        covered = Math.max(covered, picture.bottom - records.top);
        stayed ||= scrollY > 200 && picture.top > 0;
      }
      return { covered: Math.round(covered), stayed, room: rect(".side").height > 900 };
    });
    expect(found.covered <= 0, `${name}: the picture lies ${found.covered}px over the records`);
    expect(found.stayed || !found.room, `${name}: the picture does not stay beside its controls`);
    await close();
  }
}

/** Coming to export leads to its form, and a number typed digit by digit is drawn once (P7). */
async function checkExport(browser: Browser, url: string): Promise<void> {
  const path = `${runPath(FINISHED)}/export`;
  const screen: Screen = { name: "export", title: "", path, ready: ".preview img:not([hidden])" };
  const { page, close } = await open(browser, url, screen, 390, "light");
  const summary = page.locator(".export summary");
  const now = await summary.evaluate((e) => ({
    top: e.getBoundingClientRect().top,
    focused: e === document.activeElement,
  }));
  expect(now.top >= 0 && now.top < 422, `書き出す leads to a page with its form at ${now.top}px`);
  expect(now.focused, "書き出す does not give the focus to the form");
  await page.getByLabel("指定方法").selectOption("width");
  const drawn: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/preview?")) drawn.push(new URL(r.url()).searchParams.get("width") ?? "");
  });
  const before = await page.locator(".preview img:not([hidden])").getAttribute("src");
  await page.getByLabel("幅", { exact: true }).pressSequentially("1200", { delay: 80 });
  expect(
    (await page.locator(".preview img:not([hidden])").getAttribute("src")) === before,
    "the picture before goes away while a size is typed",
  );
  await page.locator('.preview img:not([hidden])[src*="width=1200"]').waitFor();
  expect(drawn.join() === "1200", `typing 1200 draws the widths ${drawn.join(", ")}`);
  await close();
}

/** A video is made on the page: how far it is, stopping it, and the file that is saved (P8). */
async function checkVideo(browser: Browser, url: string): Promise<void> {
  // A computer without ffmpeg can take the pictures all the same; CI installs it.
  if (!hasFfmpeg() && process.env.CI === undefined) {
    console.log("ffmpeg がないので、動画の書き出しは確かめません");
    return;
  }
  const screen = SCREENS.find((s) => s.name === "atelier-export-video") as Screen;
  const { page, close } = await open(browser, url, screen, 390, "light");
  await page.getByLabel("最初の版からここまで").check();
  const make = page.locator(".export").getByRole("button", { name: "書き出す" });
  await make.click();
  const cancel = page.getByRole("button", { name: "取り消す" });
  expect(await cancel.evaluate((e) => e === document.activeElement), "取り消す has no focus");
  await page.locator(".making progress[value]").waitFor();
  await cancel.click();
  await make.waitFor();
  expect((await page.locator(".making").count()) === 0, "a stopped video is still being made");
  const saved = page.waitForEvent("download");
  await make.click();
  const file = await saved;
  const name = file.suggestedFilename();
  expect(/-v3-whole-\d+x\d+\.mp4$/.test(name), `the video is saved as ${name}`);
  const bytes = statSync(await file.path()).size;
  expect(bytes > 10_000 && bytes < 2_000_000, `the video has ${bytes} bytes`);
  await page.getByRole("link", { name: "もう一度保存する" }).waitFor();
  await close();
}

/** In the gallery, a video covers its picture and moves nothing, and is loaded only once played (P9). */
async function checkGallery(browser: Browser, url: string): Promise<void> {
  const screen = SCREENS.find((s) => s.name === "gallery") as Screen;
  for (const width of [390, 1440]) {
    const { page, close } = await open(browser, url, screen, width, "light");
    const asked: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith(".mp4")) asked.push(r.url());
    });
    const figure = page.locator("figure").first();
    const place = async (what: string) => {
      const box = await figure.locator(what).boundingBox();
      if (box === null) throw new Error(`${what} is not shown`);
      return box;
    };
    const [picture, title] = [await place("img"), await place("h2")];
    // From the keyboard: the way in is a control of the page like any other.
    await figure.locator("summary").focus();
    await page.keyboard.press("Enter");
    await figure.locator("video").waitFor();
    const [video, after] = [await place("video"), await place("h2")];
    const off = Math.max(
      ...(["x", "y", "width", "height"] as const).map((k) => Math.abs(video[k] - picture[k])),
    );
    expect(off < 1.5, `${width}px: the video is ${off.toFixed(1)}px off its picture`);
    expect(Math.abs(after.y - title.y) < 1, `${width}px: the text moves when the video opens`);
    await page.waitForTimeout(300);
    expect(
      asked.length === 0,
      `${width}px: ${asked.length} videos are loaded before one is played`,
    );
    // This browser has no H.264, so that it asks for the file is all there is to see.
    await figure
      .locator("video")
      .evaluate((v) => void (v as HTMLVideoElement).play().catch(() => 0));
    await page.waitForTimeout(500);
    expect(asked.length > 0, `${width}px: playing does not load the video`);
    expect(
      new Set(asked).size === 1,
      `${width}px: playing one loads ${new Set(asked).size} videos`,
    );
    await close();
  }
}

/** How long a history of many runs takes until its first picture shows, on a server just started. */
async function timeHistory(browser: Browser, root: string, count: number): Promise<string> {
  const runsDir = join(root, "many");
  mkdirSync(runsDir);
  await makeRuns(runsDir, count, 10);
  const server = await startWatchServer({ runsDir, port: 0, cacheDir: join(root, "many-cache") });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const first = async () => {
      const from = performance.now();
      await page.goto(new URL("/app/", server.url).href);
      await page.waitForFunction(() => {
        const img = document.querySelector<HTMLImageElement>(".run img");
        return img?.complete === true && img.naturalWidth > 0;
      });
      return Math.round(performance.now() - from);
    };
    return `履歴 ${count} 件を開いて最初の絵が出るまで: 初回 ${await first()} ms、2回目 ${await first()} ms`;
  } finally {
    // First the page: the server waits for the connections it keeps open.
    await page.close();
    await server.close();
  }
}

/**
 * Follows a run while its painting arrives op by op, as from a model that streams: how long an op
 * takes from the file to the canvas, and how soon the page answers a key while it paints a render of
 * more than 2 MB. Both are only told; that the canvas ends on the right picture is checked.
 */
async function followRun(browser: Browser, root: string): Promise<string> {
  const runsDir = join(root, "live");
  const run = join(runsDir, "20261230-100000-live");
  mkdirSync(run, { recursive: true });
  const { examples } = loadExamples();
  const drawn = (id: string) => {
    const example = examples.find((e) => e.id === id);
    if (example === undefined) throw new Error(`config/examples has no ${id}`);
    return drawExample(example);
  };
  const [light, heavy, lettered] = [
    await drawn("lemons-and-jug"),
    await drawn("autumn-stream"),
    await drawn("fireworks-poster"),
  ];
  // Written aside and then put in place, as the harness does.
  const write = (file: string, data: string | Buffer) => {
    writeFileSync(join(run, `.${file}`), data);
    renameSync(join(run, `.${file}`), join(run, file));
  };
  const progress = (phase: string, iteration: number) =>
    write(
      "progress.json",
      JSON.stringify({
        runId: "live",
        brief: "描いている途中の絵",
        phase,
        phaseSince: new Date().toISOString(),
        iteration,
        maxIterations: 3,
        scores: [],
        changed: [],
        pid: process.pid,
      }),
    );
  const render = (painting: Painting, iteration: number, partial: boolean) => {
    const changed = painting.layers.map((l) => l.id);
    write(
      "latest.json",
      JSON.stringify({
        runId: "live",
        iteration,
        changed,
        painting,
        ...(partial ? { partial } : {}),
      }),
    );
  };
  progress("planning", 0);
  const server = await startWatchServer({ runsDir, port: 0, cacheDir: join(root, "live-cache") });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (err) => problems.push(`live: ${err.message}`));
  try {
    await page.addInitScript("globalThis.__name = (f) => f");
    await page.goto(new URL("/app/#/latest", server.url).href);
    await page.getByText("Planner が計画を立てています").waitFor();
    // When each count of painted ops was first told beside the picture.
    await page.evaluate(() => {
      const seen: [number, number][] = [];
      Object.assign(globalThis, { seen });
      new MutationObserver(() => {
        const n = Number(
          /（(\d+)\//.exec(document.querySelector(".stroke")?.textContent ?? "")?.[1],
        );
        if (n > (seen.at(-1)?.[0] ?? 0)) seen.push([n, Date.now()]);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    progress("painting", 1);
    const written: number[] = [];
    const total = light.layers.reduce((n, l) => n + l.ops.length, 0);
    for (let count = 1; count <= total; count++) {
      let left = count;
      const layers = light.layers.flatMap((l) => {
        const ops = l.ops.slice(0, Math.max(0, left));
        left -= l.ops.length;
        return ops.length > 0 ? [{ ...l, ops }] : [];
      });
      written.push(Date.now());
      render({ ...light, layers: layers as unknown as Painting["layers"] }, 1, count < total);
      await page.waitForTimeout(100);
    }
    await page.getByText(`反復 1・${total}/${total} 筆`).waitFor();
    const seen = await page.evaluate(() => (globalThis as unknown as { seen: number[][] }).seen);
    const waits = written
      .map((at, i) => (seen.find(([n]) => (n ?? 0) > i)?.[1] ?? Number.NaN) - at)
      .sort((a, b) => a - b);
    write("iter-01.png", renderPainting(light).png);
    const away = await apart(page, "/runs/20261230-100000-live/iter-01.png");
    expect(away < 2, `the live painting ends ${away.toFixed(2)} of 255 away from the picture`);

    // Keys pressed while a large render is painted, and how long the page took to show them.
    await page.evaluate(() => {
      const took: number[] = [];
      Object.assign(globalThis, { took });
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (e.name === "keydown") took.push(e.duration);
      }).observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
    });
    progress("painting", 2);
    render(heavy, 2, false);
    await page.locator(".stroke", { hasText: "反復 2" }).waitFor();
    const note = page.getByLabel("次の描き直しへの指示");
    await note.focus();
    const typed = 40;
    for (let i = 0; i < typed; i++) {
      await page.keyboard.press("a");
      await page.waitForTimeout(100);
    }
    expect((await note.inputValue()).length === typed, "keys are lost while a painting is painted");
    const took = await page.evaluate(() => (globalThis as unknown as { took: number[] }).took);

    // Someone who comes now sees all there is at once, its letters in the right fonts.
    progress("critiquing", 3);
    render(lettered, 3, false);
    write("iter-03.png", renderPainting(lettered).png);
    await page.reload();
    await page.locator(".stroke", { hasText: "反復 3" }).waitFor();
    await page.getByText("Critic が反復 3 を見ています").waitFor();
    const letters = await apart(page, "/runs/20261230-100000-live/iter-03.png");
    expect(letters < 2, `a painting with letters is ${letters.toFixed(2)} of 255 away`);

    const late = waits[Math.ceil(waits.length * 0.95) - 1];
    return `描いている途中の絵: 命令がファイルに書かれてから画面に出るまで、95% が ${late} ms 以内（最長 ${waits.at(-1)} ms、${total} 命令）。2 MB の絵を描き足している間にキーを ${typed} 回押し、画面に出るまで最長 ${Math.max(16, ...took)} ms`;
  } finally {
    await page.close();
    await server.close();
  }
}

/** One page with every picture, to look through. */
function overview(): string {
  const shots = (s: Screen) =>
    SCHEMES.flatMap((scheme) =>
      WIDTHS.map(
        (w) =>
          `<a href="${s.name}-${w}-${scheme}.jpg"><img loading="lazy" src="${s.name}-${w}-${scheme}.jpg" alt="${s.title} ${w}px ${scheme}"></a>`,
      ),
    ).join("");
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><title>画面の一覧</title>
<style>body{font-family:system-ui;margin:1rem}div{display:flex;gap:.5rem;overflow-x:auto;align-items:start}img{height:420px;border:1px solid #999}</style>
${SCREENS.map((s) => `<h2>${s.title}</h2><div>${shots(s)}</div>`).join("\n")}</html>\n`;
}

// First, so that a computer without Chromium says so at once.
const browser = await chromium.launch();
const root = mkdtempSync(join(tmpdir(), "gaka-screens-"));
const runsDir = join(root, "runs");
mkdirSync(runsDir);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await writeRuns(runsDir);
const server = await startWatchServer({
  runsDir,
  port: 0,
  cacheDir: join(root, "cache"),
  paint: true,
  // Only whether a key is there is read; no run starts from here.
  env: { ANTHROPIC_API_KEY: "none" },
});
try {
  await each(SCREENS, 4, async (s) => {
    for (const width of [NARROWEST, ...WIDTHS])
      for (const scheme of width === NARROWEST ? (["light"] as const) : SCHEMES)
        await take(browser, server.url, s, width, scheme).catch((err: unknown) =>
          problems.push(`${s.name} at ${width}px (${scheme}): ${String(err).split("\n")[0]}`),
        );
    console.log(`took ${s.name}`);
  });
  await checkKeyboard(browser, server.url).catch((err: unknown) =>
    problems.push(`keyboard: ${String(err).split("\n")[0]}`),
  );
  for (const [name, check] of [
    ["phone", checkPhone],
    ["wide", checkWide],
    ["export", checkExport],
    ["video", checkVideo],
    ["gallery", checkGallery],
  ] as const)
    await check(browser, server.url).catch((err: unknown) =>
      problems.push(`${name}: ${String(err).split("\n")[0]}`),
    );
  const count = Number(values.runs);
  const time = count > 0 ? await timeHistory(browser, root, count) : "";
  const live = await followRun(browser, root).catch((err: unknown) => {
    problems.push(`live: ${String(err).split("\n")[0]}`);
    return "";
  });
  const found = [...new Set(problems)];
  writeFileSync(join(out, "index.html"), overview());
  writeFileSync(
    join(out, "report.md"),
    `${[
      `画面 ${SCREENS.length} 種類を、幅 ${WIDTHS.join("、")}px の明るい配色と暗い配色で撮影しました。`,
      ...[time, live].filter((line) => line !== ""),
      found.length === 0
        ? `横のはみ出し（幅 ${NARROWEST}px も含む）、見出しへのフォーカス、キーボードでの操作、スマホの幅での最初の画面、広い画面で絵が残る範囲、書き出しの縮小表示、動画の書き出し、ギャラリーの動画に問題はありません。`
        : `問題 ${found.length} 件:\n\n${found.map((p) => `- ${p}`).join("\n")}`,
    ].join("\n\n")}\n`,
  );
  for (const line of [time, live]) if (line !== "") console.log(line);
  for (const p of found) console.error(p);
  if (found.length > 0) process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
  rmSync(root, { recursive: true, force: true });
}
