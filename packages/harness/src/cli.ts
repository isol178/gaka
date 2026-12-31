// Usage: pnpm gaka paint --brief "..." --painter <profile> --critic <profile> [options]
//        pnpm gaka recap <runDir>   (rebuild recap.md from a run's session.json; no model calls)
//        pnpm gaka watch [runDir] [--port N]   (the atelier of the newest run, or of one, as it is painted)
//        pnpm gaka serve [--port N]   (local pages: the history of runs and each run's atelier)
//        pnpm gaka export <runDir> [--version N] [--format png|jpeg|svg] [--scale 1|2|4 | --width W
//          | --height H] [--quality Q] [--transparent [--omit <layer>]...] [--out file]
//        pnpm gaka export <runDir> --format mp4|gif [--version N] [--whole] [--long-side PX]
//          [--out file]   (how it was painted, as a video; needs ffmpeg)
//        pnpm gaka note [runDir] "<text>"   (an instruction for the next revision of a running paint)
//        pnpm gaka note [runDir] --base N ["<text>"]   (paint the next revision from iteration N)
//        pnpm gaka paint --from runs/<time>/iter-03.json [--note "..."] ...   (branch from a version)
//        pnpm gaka paint --approve-plan ...   (approve the plan before painting)
//        pnpm gaka replay --case <id> | --cassette <file> --brief "..."   (a slow replay, for the
//          local pages; no model is called)
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { type ImageFormat, shrinkImage } from "@gaka/renderer/node";
import { lineage } from "./branch.ts";
import {
  drawVersions,
  EXAMPLE_CATEGORIES,
  EXAMPLES_DIR,
  exampleFromRun,
  writeExample,
} from "./examples.ts";
import { exportImage, loadVersion, loadVersionsUpTo } from "./export.ts";
import {
  ExportError,
  exportFileName,
  isVideo,
  type VideoFormat,
  videoSize,
} from "./export-plan.ts";
import { loadProfiles } from "./model/profiles.ts";
import { appendNote, appendRewind, noteInbox } from "./notes.ts";
import type { ObservationCondition } from "./observe.ts";
import { MODEL_PROFILES_DIR, REPO_ROOT } from "./paths.ts";
import type { Plan } from "./plan.ts";
import {
  formatPlan,
  type PlanReviewRound,
  type PlanVerdict,
  parsePlanAnswer,
  planQuestion,
} from "./plan-review.ts";
import { formatProgressLine, type Progress, progressWriter } from "./progress.ts";
import { renderRecap } from "./recap.ts";
import { loadReplayCase, type ReplaySetup, replaySession } from "./replay.ts";
import { requirementLine } from "./requirements.ts";
import {
  formatVersionQuestion,
  isRunning,
  parseVersionAnswer,
  type VersionQuestion,
} from "./rewind.ts";
import {
  type PaintOptions,
  type PaintResult,
  type PaintSetup,
  PaintSetupError,
  preparePaint,
  runPaint,
} from "./run.ts";
import { newestRun, startWatchServer } from "./serve/server.ts";
import { type LargeChange, runSession, SessionError, type SessionRecord } from "./session.ts";
import { hasFfmpeg, NO_FFMPEG, planVideo, writeVideo } from "./video.ts";

/** gaka export's own options. Width and height have no default here, unlike for gaka paint. */
const EXPORT_OPTIONS = {
  version: { type: "string" },
  format: { type: "string" },
  scale: { type: "string" },
  quality: { type: "string" },
  transparent: { type: "boolean" },
  omit: { type: "string", multiple: true },
  json: { type: "boolean" },
  /** For the pages' preview: the long side of the picture, made small after it is drawn. */
  fit: { type: "string" },
  /** For a video: every version up to this one, and its size. */
  whole: { type: "boolean" },
  "long-side": { type: "string" },
} as const;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    brief: { type: "string" },
    painter: { type: "string" },
    critic: { type: "string" },
    planner: { type: "string" },
    condition: { type: "string", default: "B" },
    iterations: { type: "string", default: "5" },
    retries: { type: "string", default: "2" },
    "image-budget": { type: "string", default: "4000" },
    width: { type: "string", default: "1024" },
    height: { type: "string", default: "768" },
    seed: { type: "string", default: "42" },
    out: { type: "string" },
    port: { type: "string", default: "4173" },
    auto: { type: "boolean", default: false },
    "budget-usd": { type: "string" },
    "target-score": { type: "string" },
    "max-layers": { type: "string" },
    "max-ops": { type: "string" },
    from: { type: "string" },
    note: { type: "string" },
    base: { type: "string" },
    style: { type: "string" },
    "no-style": { type: "boolean", default: false },
    "no-compare": { type: "boolean", default: false },
    "no-planner": { type: "boolean", default: false },
    "no-composition": { type: "boolean", default: false },
    "no-scripts": { type: "boolean", default: false },
    "approve-plan": { type: "boolean", default: false },
    case: { type: "string" },
    cassette: { type: "string" },
    suite: { type: "string" },
    "interval-ms": { type: "string", default: "1500" },
    compare: { type: "boolean", default: false },
    composition: { type: "boolean", default: false },
    requirements: { type: "boolean", default: false },
    scripts: { type: "boolean", default: false },
    ...EXPORT_OPTIONS,
    // gaka example
    id: { type: "string" },
    title: { type: "string" },
    category: { type: "string" },
    earlier: { type: "boolean" },
    dir: { type: "string" },
  },
});

/** gaka export --format mp4|gif: how a version was painted, or every version up to it. */
async function exportVideo(
  runDir: string,
  format: VideoFormat,
  opts: {
    version: number | undefined;
    longSide: number | undefined;
    whole: boolean;
    out: string | undefined;
    json: boolean;
  },
): Promise<void> {
  if (!hasFfmpeg()) throw new ExportError(NO_FFMPEG);
  const { version, painting } = loadVersion(runDir, opts.version);
  const size = videoSize(painting.canvas, opts.longSide);
  const versions = opts.whole ? loadVersionsUpTo(runDir, version) : [{ version, painting }];
  const plan = planVideo(
    versions.map((v) => v.painting),
    { given: versions.length > 1 && versions[0]?.version === 0 },
  );
  const name = exportFileName(basename(resolve(runDir)), version, size, format, {
    whole: opts.whole,
  });
  const out = opts.out ?? join(runDir, "exports", name);
  mkdirSync(dirname(out), { recursive: true });
  // Stopped, it takes ffmpeg and the unfinished file with it.
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());
  let told = -1;
  const onFrame = (frame: number, of: number) => {
    const percent = Math.floor((100 * frame) / of);
    if (percent === told) return;
    told = percent;
    // A line of its own each time for the local pages, which show it; on a terminal, one line.
    if (opts.json) console.log(JSON.stringify({ percent }));
    else if (process.stderr.isTTY) process.stderr.write(`\r描いています ${percent}%`);
  };
  try {
    await writeVideo(plan, { format, size, out, signal: stop.signal, onFrame });
  } catch (err) {
    if (stop.signal.aborted) throw new ExportError("書き出しを取りやめました");
    throw err;
  } finally {
    if (!opts.json && process.stderr.isTTY) process.stderr.write("\n");
  }
  console.log(opts.json ? JSON.stringify({ file: out, name, format }) : out);
}

if (positionals[0] === "recap") {
  const runDir = positionals[1];
  if (!runDir) {
    console.error("usage: gaka recap <runDir>");
    process.exit(2);
  }
  const saved = JSON.parse(readFileSync(join(runDir, "session.json"), "utf8")) as SessionRecord;
  const recapPath = join(runDir, "recap.md");
  writeFileSync(recapPath, renderRecap(saved, { lineage: lineage(saved, REPO_ROOT) }));
  console.log(recapPath);
  process.exit(0);
}

if (positionals[0] === "note") {
  // gaka note [runDir] "<text>": the run directory is optional; without it, the newest run.
  // With --base the text may be left out, so a lone argument that is a folder is the run.
  const [first, second] = positionals.slice(1);
  const onlyRun =
    values.base !== undefined &&
    first !== undefined &&
    second === undefined &&
    existsSync(first) &&
    statSync(first).isDirectory();
  // A mistyped folder must not become an instruction for whichever run is newest.
  if (
    values.base !== undefined &&
    first !== undefined &&
    second === undefined &&
    !onlyRun &&
    /^\S*[/\\]\S*$|^\d{4}-\d{2}-\d{2}T/.test(first)
  ) {
    console.error(
      `gaka note: ${first} というフォルダはありません。指示の文を渡すときは、実行のフォルダも指定してください`,
    );
    process.exit(2);
  }
  const [runArg, textArg] = second !== undefined || onlyRun ? [first, second] : [undefined, first];
  const runDir = runArg ?? newestRun(join(REPO_ROOT, "runs"));
  if (runDir === undefined || (textArg === undefined && values.base === undefined)) {
    console.error(
      'usage: gaka note [runDir] "<instruction for the next revision>"\n' +
        '       gaka note [runDir] --base <iteration> ["<instruction>"]',
    );
    process.exit(2);
  }
  const progressFile = join(runDir, "progress.json");
  const phase = existsSync(progressFile)
    ? (JSON.parse(readFileSync(progressFile, "utf8")) as Progress).phase
    : undefined;
  if (!isRunning(phase)) {
    console.error(`${runDir} は実行中ではないので、指示を追加できません`);
    process.exit(1);
  }
  try {
    if (values.base === undefined) appendNote(runDir, textArg);
    else
      appendRewind(runDir, /^\d+$/.test(values.base) ? Number(values.base) : values.base, textArg);
  } catch (err) {
    console.error(`gaka note: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  console.error(`${runDir} に指示を追加しました。次の描き直しで使います`);
  process.exit(0);
}

if (positionals[0] === "export") {
  // A version of a run, drawn again as PNG, JPEG or SVG (docs/plans/web-ui.md, P7).
  const { values: opts } = parseArgs({
    allowPositionals: true,
    options: {
      ...EXPORT_OPTIONS,
      width: { type: "string" },
      height: { type: "string" },
      out: { type: "string" },
    },
  });
  const runDir = positionals[1];
  if (runDir === undefined) {
    console.error(
      "usage: gaka export <runDir> [--version N] [--format png|jpeg|svg] [--scale 1|2|4 | --width W | --height H] [--quality Q] [--transparent [--omit <layer>]...] [--out file]\n" +
        "       gaka export <runDir> --format mp4|gif [--version N] [--whole] [--long-side PX] [--out file]",
    );
    process.exit(2);
  }
  const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
  try {
    if (opts.format !== undefined && isVideo(opts.format)) {
      const { format } = opts;
      const images = ["scale", "width", "height", "quality", "transparent", "omit", "fit"] as const;
      const wrong = images.filter((o) => opts[o] !== undefined);
      if (wrong.length > 0) {
        throw new ExportError(
          `動画と GIF では ${wrong.map((o) => `--${o}`).join("、")} を使えません。大きさは --long-side で指定してください`,
        );
      }
      await exportVideo(runDir, format, {
        version: num(opts.version),
        longSide: num(opts["long-side"]),
        whole: opts.whole === true,
        out: opts.out,
        json: opts.json === true,
      });
      process.exit(0);
    }
    if (opts.whole || opts["long-side"] !== undefined) {
      throw new ExportError("--whole と --long-side は、動画と GIF だけで使えます");
    }
    const { version, painting } = loadVersion(runDir, num(opts.version));
    const format = (opts.format ?? "png") as ImageFormat;
    const scale = num(opts.scale);
    const width = num(opts.width);
    const height = num(opts.height);
    const quality = num(opts.quality);
    const result = exportImage(painting, {
      format,
      ...(scale !== undefined ? { scale } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(quality !== undefined ? { quality } : {}),
      ...(opts.transparent ? { transparent: true } : {}),
      ...(opts.omit !== undefined ? { omit: opts.omit } : {}),
    });
    const name = exportFileName(basename(resolve(runDir)), version, result, format, {
      transparent: opts.transparent === true,
      ...(opts.transparent && opts.omit !== undefined ? { omit: opts.omit } : {}),
      ...(quality !== undefined ? { quality } : {}),
    });
    // --fit is for the pages' preview: drawn at the size asked for, then made small, so it shows
    // what that size looks like (noise is one pixel at any size).
    const fit = num(opts.fit);
    const data = fit === undefined ? result.data : await shrinkImage(result.data, fit);
    const out = opts.out ?? join(runDir, "exports", name);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, data);
    for (const w of result.warnings) console.error(`注意: ${w}`);
    // --json is for the local pages, which run this as a child process.
    const done = {
      file: out,
      name,
      format: fit === undefined ? format : "png",
      warnings: result.warnings,
    };
    console.log(opts.json ? JSON.stringify(done) : out);
    process.exit(0);
  } catch (err) {
    console.error(`gaka export: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}

if (positionals[0] === "example") {
  // A finished run as a worked example of a brief (docs/plans/web-ui.md, P4).
  const { values: opts } = parseArgs({
    allowPositionals: true,
    options: {
      id: { type: "string" },
      title: { type: "string" },
      category: { type: "string" },
      version: { type: "string" },
      earlier: { type: "boolean" },
      dir: { type: "string" },
    },
  });
  const runDir = positionals[1];
  if (runDir === undefined || !opts.id || !opts.title || !opts.category) {
    const kinds = Object.keys(EXAMPLE_CATEGORIES).join("|");
    console.error(
      `usage: gaka example <runDir> --id <id> --title "<title>" --category <${kinds}> [--version N] [--earlier] [--dir config/examples]`,
    );
    process.exit(2);
  }
  try {
    const example = exampleFromRun(runDir, {
      id: opts.id,
      title: opts.title,
      category: opts.category,
      ...(opts.version !== undefined ? { version: Number(opts.version) } : {}),
      ...(opts.earlier ? { earlier: true } : {}),
    });
    // The lines of the scripts are not kept, so make sure they come out the same again.
    await drawVersions(example);
    const path = writeExample(example, opts.dir ?? EXAMPLES_DIR);
    const cost = example.costUsd === undefined ? "記録なし" : `$${example.costUsd.toFixed(4)}`;
    console.error(`反復 ${example.iterations} 回、費用の目安 ${cost}（${example.models.painter}）`);
    console.log(path);
    process.exit(0);
  } catch (err) {
    console.error(`gaka example: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}

/** Says what to do when another gaka serve or gaka watch has the port, instead of a stack trace. */
function portTaken(err: unknown): never {
  if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
  console.error(
    `ポート ${values.port} は使用中です。gaka serve か gaka watch を開いたままなら、http://127.0.0.1:${values.port}/app/#/latest で最新の実行のアトリエを見られます。別に開くときは --port で番号を変えてください`,
  );
  process.exit(1);
}

if (positionals[0] === "serve") {
  // The history and the atelier of every run under runs/ (docs/plans/web-ui.md).
  const served = await startWatchServer({
    runsDir: join(REPO_ROOT, "runs"),
    port: Number(values.port),
    paint: true,
  }).catch(portTaken);
  console.error(`${served.url}app/ で履歴とアトリエを開けます（Ctrl+C で終了）`);
  // A run started from the pages stops at its next break, keeping what was paid for; a second
  // Ctrl+C ends everything at once.
  let closing = false;
  process.on("SIGINT", () => {
    if (closing) process.exit(130);
    closing = true;
    console.error(
      "画面から始めた実行があれば区切りのよいところで止めてから終了します。今すぐ終えるには、もう一度 Ctrl+C を押してください",
    );
    void served.close().then(() => process.exit(0));
  });
  await new Promise(() => {});
}

if (positionals[0] === "watch") {
  const runsDir = join(REPO_ROOT, "runs");
  // A run anywhere: the pages find it by its name in the folder it is in.
  const run = positionals[1] === undefined ? undefined : resolve(positionals[1]);
  const watch = await startWatchServer({
    runsDir: run === undefined ? runsDir : dirname(run),
    port: Number(values.port),
  }).catch(portTaken);
  const page = run === undefined ? "#/latest" : `#/runs/${encodeURIComponent(basename(run))}`;
  console.error(
    `${watch.url}app/${page} で${positionals[1] ? ` ${positionals[1]} ` : "最新の実行"}のアトリエを開けます（Ctrl+C で終了）`,
  );
  await new Promise(() => {});
}

if (positionals[0] === "replay") {
  // A cassette replayed slowly, so the local pages can be tried without paying for a model.
  // Its own options, without defaults, so that what is given can override a case, and any other
  // option is refused instead of quietly ignored: a replay with other settings goes out of step.
  let setup: ReplaySetup;
  try {
    const { values: r } = parseArgs({
      allowPositionals: true,
      options: {
        case: { type: "string" },
        suite: { type: "string" },
        cassette: { type: "string" },
        brief: { type: "string" },
        condition: { type: "string" },
        iterations: { type: "string" },
        retries: { type: "string" },
        "image-budget": { type: "string" },
        width: { type: "string" },
        height: { type: "string" },
        seed: { type: "string" },
        out: { type: "string" },
        "interval-ms": { type: "string" },
        compare: { type: "boolean" },
        composition: { type: "boolean" },
        requirements: { type: "boolean" },
        scripts: { type: "boolean" },
        "budget-usd": { type: "string" },
        "target-score": { type: "string" },
        "max-layers": { type: "string" },
        "max-ops": { type: "string" },
      },
    });
    const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
    let base: ReplaySetup;
    if (r.case !== undefined) {
      if (r.cassette !== undefined)
        throw new Error("--case and --cassette cannot be used together");
      base = loadReplayCase(r.suite ?? join(REPO_ROOT, "evals/suites/replay.json"), r.case);
    } else if (r.cassette !== undefined && r.brief !== undefined) {
      base = { brief: r.brief, cassette: r.cassette, condition: "B" };
    } else {
      throw new Error(
        'usage: gaka replay --case <replay case id> | --cassette <file> --brief "<text>" ' +
          "[--condition A|B|C] [--iterations N] [--retries N] [--image-budget N] [--compare] " +
          "[--composition] [--requirements] [--scripts] [--budget-usd N] [--target-score N] [--max-layers N] " +
          "[--max-ops N] [--interval-ms N] [--out dir]",
      );
    }
    const limits = {
      ...base.limits,
      ...(r["budget-usd"] !== undefined ? { budgetUsd: Number(r["budget-usd"]) } : {}),
      ...(r["target-score"] !== undefined ? { targetScore: Number(r["target-score"]) } : {}),
      ...(r["max-layers"] !== undefined ? { maxLayers: Number(r["max-layers"]) } : {}),
      ...(r["max-ops"] !== undefined ? { maxOps: Number(r["max-ops"]) } : {}),
    };
    const given = {
      ...(r.brief !== undefined ? { brief: r.brief } : {}),
      ...(r.condition !== undefined ? { condition: r.condition as ObservationCondition } : {}),
      ...(num(r.iterations) !== undefined ? { maxIterations: Number(r.iterations) } : {}),
      ...(num(r.retries) !== undefined ? { maxRetries: Number(r.retries) } : {}),
      ...(num(r["image-budget"]) !== undefined
        ? { imageTokenBudget: Number(r["image-budget"]) }
        : {}),
      ...(r.compare ? { compare: true } : {}),
      ...(r.composition ? { composition: true } : {}),
      ...(r.requirements ? { requirements: true } : {}),
      ...(r.scripts ? { scripts: true } : {}),
      ...(Object.keys(limits).length > 0 ? { limits } : {}),
      ...(r.width !== undefined || r.height !== undefined || r.seed !== undefined
        ? {
            canvas: {
              width: Number(r.width ?? base.canvas?.width ?? values.width),
              height: Number(r.height ?? base.canvas?.height ?? values.height),
              seed: Number(r.seed ?? base.canvas?.seed ?? values.seed),
            },
          }
        : {}),
    };
    setup = { ...base, ...given };
  } catch (err) {
    console.error(`gaka replay: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  const delayMs = Number(values["interval-ms"]);
  if (!(delayMs >= 0)) {
    console.error("--interval-ms must be 0 or more");
    process.exit(2);
  }
  const cassetteFile = isAbsolute(setup.cassette)
    ? setup.cassette
    : join(REPO_ROOT, setup.cassette);
  const turns = JSON.parse(readFileSync(cassetteFile, "utf8"));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const replayDir = values.out ?? join(REPO_ROOT, "runs", `${stamp}-replay`);
  const canvas = {
    width: Number(values.width),
    height: Number(values.height),
    seed: Number(values.seed),
  };
  mkdirSync(replayDir, { recursive: true });
  const writeReplayProgress = progressWriter(replayDir);
  const replayIterations = setup.maxIterations ?? 5;
  console.error(`再生しています。pnpm gaka watch ${replayDir} で見られます`);
  let replayed: SessionRecord;
  let replayError: string | undefined;
  try {
    replayed = await runSession({
      ...replaySession(setup, turns, loadProfiles(MODEL_PROFILES_DIR), { canvas, delayMs }),
      outDir: replayDir,
      notes: noteInbox(replayDir),
      onEvent: (event) => {
        writeReplayProgress(event);
        const line = formatProgressLine(event, replayIterations);
        if (line !== undefined) console.error(line);
      },
    });
  } catch (err) {
    if (!(err instanceof SessionError)) throw err;
    replayed = err.record;
    replayError = err.message;
  }
  // Like gaka paint: the reason goes into the recap, and a replay that broke off is a failure.
  const recap = renderRecap(replayed, replayError !== undefined ? { error: replayError } : {});
  writeFileSync(join(replayDir, "recap.md"), recap);
  if (replayError !== undefined) console.error(`gaka replay: ${replayError}`);
  console.log(replayDir);
  process.exit(replayError === undefined ? 0 : 1);
}

if (values.base !== undefined) {
  console.error("--base picks a version of a running paint, so it goes with gaka note");
  process.exit(2);
}

// 巻き戻しと分岐 (roadmap item 4): --from starts from an earlier run's iteration.
if (
  positionals[0] !== "paint" ||
  (!values.brief && !values.from) ||
  !values.painter ||
  !values.critic
) {
  console.error(
    'usage: gaka paint --brief "<text>" --painter <profile-id> --critic <profile-id> ' +
      "[--planner <profile-id> | --no-planner] [--condition A|B|C] [--iterations N] [--out dir]\n" +
      "       [--auto --budget-usd <USD>] [--target-score <0-10>]\n" +
      "       [--max-layers N] [--max-ops N]  (no limit by default)\n" +
      '       [--from runs/<time>/iter-NN.json [--note "<instruction>"]]  (--brief is optional with --from)\n' +
      "       [--style <file> | --no-style]  (default: the nearest GAKA.md above the run folder)\n" +
      "       [--no-compare]  (skip asking the Critic whether each revision beats the one before)\n" +
      "       [--no-composition]  (skip asking the Critic how the eye moves over the picture)\n" +
      "       [--no-scripts]  (keep the Painter from computing shapes with JavaScript, run in a sandbox)\n" +
      "       [--approve-plan]  (show the plan and wait for approval before painting)\n" +
      "       gaka recap <runDir>\n" +
      '       gaka note [runDir] "<instruction>"\n' +
      '       gaka note [runDir] --base <iteration> ["<instruction>"]\n' +
      "       gaka watch [runDir] [--port N]\n" +
      `profiles: ${[...loadProfiles(MODEL_PROFILES_DIR).keys()].join(", ")}`,
  );
  process.exit(2);
}

const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
const options: PaintOptions = {
  ...(values.brief !== undefined ? { brief: values.brief } : {}),
  ...(values.from !== undefined ? { from: values.from } : {}),
  ...(values.note !== undefined ? { note: values.note } : {}),
  painter: values.painter,
  critic: values.critic,
  ...(values.planner !== undefined ? { planner: values.planner } : {}),
  noPlanner: values["no-planner"],
  condition: values.condition as ObservationCondition,
  iterations: Number(values.iterations),
  retries: Number(values.retries),
  imageBudget: Number(values["image-budget"]),
  width: Number(values.width),
  height: Number(values.height),
  seed: Number(values.seed),
  ...(values.out !== undefined ? { out: values.out } : {}),
  auto: values.auto,
  ...(num(values["budget-usd"]) !== undefined ? { budgetUsd: Number(values["budget-usd"]) } : {}),
  ...(num(values["target-score"]) !== undefined
    ? { targetScore: Number(values["target-score"]) }
    : {}),
  ...(num(values["max-layers"]) !== undefined ? { maxLayers: Number(values["max-layers"]) } : {}),
  ...(num(values["max-ops"]) !== undefined ? { maxOps: Number(values["max-ops"]) } : {}),
  ...(values.style !== undefined ? { style: values.style } : {}),
  noStyle: values["no-style"],
  compare: !values["no-compare"],
  composition: !values["no-composition"],
  scripts: !values["no-scripts"],
  approvePlan: values["approve-plan"],
};

// 計画の承認 (roadmap item 7) waits for an answer on the terminal. A branch and --no-planner are
// refused with their own reasons by preparePaint.
if (
  values["approve-plan"] &&
  values.from === undefined &&
  !values["no-planner"] &&
  !process.stdin.isTTY
) {
  console.error("gaka paint --approve-plan waits for an answer, so it needs a terminal");
  process.exit(2);
}

let setup: PaintSetup;
try {
  setup = preparePaint(options);
} catch (err) {
  if (!(err instanceof PaintSetupError)) throw err;
  console.error(err.message);
  process.exit(2);
}
/** Asks on the terminal before a large composition change; used only when someone is there. */
async function askPerson(change: LargeChange): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const fixes = (
      change.requirements?.map(requirementLine) ??
      change.fixes.map((f) => `${f.layer}: ${f.instruction}`)
    )
      .map((line) => `  - ${line}`)
      .join("\n");
    const answer = await rl.question(
      `反復 ${change.iteration} で構図を大きく変えます（${change.reasons.join("、")}）。\n${fixes}\n続けますか？ [Y/n] `,
    );
    return !/^n/i.test(answer.trim());
  } finally {
    rl.close();
  }
}
const attended = !values.auto && process.stdin.isTTY;

/**
 * Asks which version to go on from, or which one is finished, after a revision came out worse.
 * Ctrl+D gives no answer, like leaving it to the Planner (without one, the newest version stands); Ctrl+C stops the run before more is billed.
 */
async function askVersion(question: VersionQuestion): Promise<number | undefined> {
  // The replies are paid for; keep them even if the terminal is closed instead of answering.
  setup.saveCassette(`waiting for a person to pick a version (${question.purpose})`);
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const closed = new Promise<undefined>((resolve, reject) => {
    rl.once("SIGINT", () => {
      reject(new Error("ターミナルで中断しました"));
      rl.close();
    });
    rl.once("close", () => resolve(undefined));
  });
  try {
    for (;;) {
      const typed = await Promise.race([
        // Newer versions of Node reject an open question on Ctrl+D; older ones only close.
        rl.question(formatVersionQuestion(question)).catch((err: unknown) => {
          if (err instanceof Error && err.name === "AbortError") return undefined;
          throw err;
        }),
        closed,
      ]);
      if (typed === undefined) return undefined;
      const picked = parseVersionAnswer(typed, question);
      if (picked === "planner") return undefined;
      if (picked !== undefined) return picked;
      console.error("その版はありません。上の番号から選んでください");
    }
  } finally {
    rl.close();
  }
}

/** Shows the plan on the terminal and asks until the answer is clear. */
async function reviewPlanOnTerminal(plan: Plan, round: PlanReviewRound): Promise<PlanVerdict> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    console.error(formatPlan(plan, round));
    for (;;) {
      const answer = parsePlanAnswer(await rl.question(planQuestion(round)));
      if (answer === undefined) continue;
      if (answer.verdict === "revise" && round.revisionsLeft === 0) {
        console.error("これ以上は作り直せません。y か n で答えてください");
        continue;
      }
      return answer;
    }
  } finally {
    rl.close();
  }
}

// Ctrl+C stops at the next break between steps, keeping what was paid for; a second one stops at
// once (the run then shows as stopped part way).
const stop = new AbortController();
const onInterrupt = () => {
  if (stop.signal.aborted) process.exit(130);
  stop.abort();
  console.error("区切りのよいところで止めます。今すぐ止めるには、もう一度 Ctrl+C を押してください");
};
process.on("SIGINT", onInterrupt);

// Progress goes to stderr (one line per step) and to latest.png + progress.json in outDir, so the
// painting can be followed while it is made; stdout keeps only the final JSON.
const maxIterations = options.iterations;
const { outDir } = setup;
console.error(`途中の絵は別のターミナルで pnpm gaka watch ${outDir} を開くと見られます`);
console.error(
  `次の描き直しへの指示は、そのページか pnpm gaka note ${outDir} "<指示>" で追加できます。` +
    "--base <反復の番号> を付けると、その版から描き直します",
);

let result: PaintResult;
try {
  result = await runPaint(setup, {
    onEvent: (event) => {
      const line = formatProgressLine(event, maxIterations);
      if (line !== undefined) console.error(line);
    },
    ...(attended ? { approve: askPerson, chooseVersion: askVersion } : {}),
    ...(values["approve-plan"] ? { reviewPlan: reviewPlanOnTerminal } : {}),
    signal: stop.signal,
    log: (line) => console.error(line),
  });
} catch (err) {
  if (!(err instanceof PaintSetupError)) throw err;
  console.error(err.message);
  process.exit(2);
}
const { record, error } = result;

console.log(
  JSON.stringify(
    {
      status: record.status,
      ...(error ? { error } : {}),
      iterations: record.iterations.length,
      finalScore: record.finalScore,
      ...(record.finalIteration !== undefined ? { finalIteration: record.finalIteration } : {}),
      usage: record.usage,
      costUsd: result.costUsd === undefined ? null : Number(result.costUsd.toFixed(4)),
      outDir,
      recap: result.recapPath,
    },
    null,
    2,
  ),
);
if (error) process.exitCode = 1;
// The run has ended: Ctrl+C ends the process as usual again, and nothing keeps it open.
process.off("SIGINT", onInterrupt);
