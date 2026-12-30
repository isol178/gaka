// The local web server behind gaka watch (roadmap item 2) and the pages to come for gaka serve
// (docs/plans/web-ui.md). It listens on 127.0.0.1 only and answers only to this computer's names.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FONTS } from "@gaka/renderer";
import { fontPath } from "@gaka/renderer/node";
import { EXAMPLES_DIR, exampleReader } from "../examples.ts";
import { appendUiFeedback, MAX_FEEDBACK_CHARS } from "../feedback.ts";
import { appendNote, appendRewind, MAX_NOTE_CHARS } from "../notes.ts";
import type { Progress } from "../progress.ts";
import { isRunning } from "../rewind.ts";
import { exportInfo, runExport } from "./export-route.ts";
import { FeedbackRefused, feedbackSummary, postFeedback, runFeedback } from "./feedback-route.ts";
import { imageSize, type KeptFile, KeptFiles } from "./kept-files.ts";
import { PaintRefused, PaintRuns, paintSetupInfo } from "./paint-runs.ts";
import { findRun, isAbandoned, RUN_FILE, Runs, runTime } from "./runs.ts";

/** The only address the server listens on, so nothing outside this computer can reach it (D1). */
const HOST = "127.0.0.1";

/**
 * Whether a request names this server: 127.0.0.1 or localhost, on the port it listens on. A page on
 * another site can point its own domain name at this computer (DNS rebinding); its requests then
 * carry that name, and are refused (D10).
 */
export function isOwnHost(host: string | undefined, port: number): boolean {
  return host === `${HOST}:${port}` || host === `localhost:${port}`;
}

const TYPES: Record<string, string> = {
  json: "application/json; charset=utf-8",
  png: "image/png",
  md: "text/markdown; charset=utf-8",
};

const PAGE_HTML = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gaka</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 1.5rem; background: #f6f4ef; color: #1f2a37; }
  header p { margin: .25rem 0; }
  #phase { font-weight: 600; }
  #stroke, #scores { color: #52606d; font-size: .9rem; }
  #picture { position: relative; width: fit-content; max-width: 100%; margin: 1rem 0; }
  canvas { display: block; max-width: 100%; height: auto; background: #fff;
    box-shadow: 0 2px 12px rgb(0 0 0 / 15%); }
  #gaze-marks span { position: absolute; transform: translate(-50%, -50%); width: 1.5rem; height: 1.5rem;
    box-sizing: border-box; border: 2px solid #fff; border-radius: 50%; background: #1f2a37; color: #fff;
    font-size: .8rem; font-weight: 600; line-height: 1.25rem; text-align: center; }
  #gaze { max-width: 1024px; }
  #gaze h2 { font-size: 1rem; }
  #gaze p { color: #52606d; font-size: .9rem; margin: .25rem 0; }
  #iterations { display: flex; flex-wrap: wrap; gap: .5rem; }
  #iterations figure { margin: 0; width: 160px; }
  #iterations figcaption { color: #52606d; font-size: .85rem; margin: .25rem 0; }
  #requirements { max-width: 1024px; }
  #requirements h2 { font-size: 1rem; }
  #requirements li { margin: .2rem 0; }
  #requirements .from { color: #52606d; font-size: .9rem; }
  #iterations button { font: inherit; font-size: .85rem; }
  #iterations img { width: 160px; height: auto; box-shadow: 0 1px 6px rgb(0 0 0 / 15%); }
  #note-form { display: flex; gap: .5rem; margin: 1rem 0 .25rem; max-width: 1024px; }
  #note-text { flex: 1; font: inherit; padding: .4rem .6rem; }
  #note-status, #notes { color: #52606d; font-size: .9rem; }
  #notes { padding-left: 1.2rem; }
</style>
</head>
<body>
<header>
  <p id="brief"></p>
  <p id="phase">接続しています</p>
  <p id="scores"></p>
</header>
<div id="picture"><canvas id="canvas" width="1024" height="768"></canvas><div id="gaze-marks" aria-hidden="true"></div></div>
<p id="stroke"></p>
<form id="note-form">
  <input id="note-text" maxlength="${MAX_NOTE_CHARS}" placeholder="次の描き直しへの指示（例: 空をもっと暗く）" autocomplete="off">
  <button type="submit">送信</button>
</form>
<p id="note-status"></p>
<ul id="notes"></ul>
<div id="iterations"></div>
<section id="gaze" hidden>
  <h2 id="gaze-title"></h2>
  <label><input type="checkbox" id="gaze-toggle"> 絵の上に番号を重ねる</label>
  <ol id="gaze-path"></ol>
  <p id="gaze-notes"></p>
  <p>Critic の推定です。人の視線を測ったものではありません。</p>
</section>
<section id="requirements" hidden></section>
<script type="module" src="./main.js"></script>
</body>
</html>
`;

/** One decoded path segment, or "" when it cannot be decoded. */
function segment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

/** The pages of gaka serve: the history and the atelier (docs/plans/web-ui.md, P2). */
const APP_HTML = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gaka</title>
<style>
  :root { color-scheme: light; --ink: #1f2a37; --muted: #52606d; --paper: #f6f4ef; --line: #d9d4c7;
    --accent: #8a4b14; }
  body { font-family: system-ui, sans-serif; margin: 0; background: var(--paper); color: var(--ink); }
  a { color: var(--accent); }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
  [hidden] { display: none !important; }
  .top { display: flex; gap: 1rem; align-items: baseline; padding: .75rem 1.5rem;
    border-bottom: 1px solid var(--line); }
  .home { font-weight: 700; font-size: 1.1rem; text-decoration: none; }
  .lost { margin: 0; padding: .5rem 1.5rem; background: #fff; border-bottom: 2px solid #8a3b14; color: #8a3b14; }
  .local, .meta, caption, figcaption { color: var(--muted); font-size: .9rem; }
  main { padding: 1rem 1.5rem 3rem; max-width: 1440px; }
  h1 { font-size: 1.3rem; margin: .25rem 0; }
  h2 { font-size: 1rem; margin: 1rem 0 .5rem; }
  .filters { display: flex; flex-wrap: wrap; gap: 1rem; margin: .5rem 0; }
  .filters label, .note label { display: flex; flex-direction: column; gap: .2rem; font-size: .9rem; }
  input, select, button { font: inherit; }
  textarea { box-sizing: border-box; }
  .runs { list-style: none; padding: 0; display: grid; gap: 1rem;
    grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); }
  .run { display: grid; grid-template-columns: 120px 1fr; gap: .75rem; background: #fff;
    padding: .75rem; border: 1px solid var(--line); border-radius: 6px; }
  .run p { margin: .15rem 0; }
  .thumb img { width: 120px; height: auto; display: block; }
  .no-image { display: grid; place-items: center; width: 120px; height: 90px; background: var(--paper); }
  .side-by-side { display: grid; grid-template-columns: 1fr 1fr; gap: 1.5rem; }
  img.large, .picture img { max-width: 100%; height: auto; background: #fff;
    box-shadow: 0 2px 12px rgb(0 0 0 / 15%); }
  .atelier { display: grid; gap: 1rem 1.5rem; grid-template-columns: minmax(0, 3fr) minmax(280px, 2fr);
    grid-template-areas: "status status" "control control" "picture roles" "versions roles" "note roles" "feedback roles" "export roles"; }
  .status { grid-area: status; } .picture { grid-area: picture; margin: 0; }
  .roles { grid-area: roles; } .versions { grid-area: versions; } .note { grid-area: note; }
  .cycle { list-style: none; padding: 0; display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
  .cycle li + li::before { content: "→"; margin-right: .5rem; color: var(--muted); }
  .role { display: flex; flex-direction: column; align-items: flex-start; gap: .1rem; padding: .5rem .75rem;
    background: #fff; border: 2px solid var(--line); border-radius: 6px; cursor: pointer; }
  .role[aria-pressed="true"] { border-color: var(--ink); }
  .role.working { border-color: var(--accent); animation: pulse 1.6s ease-in-out infinite; }
  .role .state { font-size: .8rem; color: var(--muted); }
  .role.working .state { color: var(--accent); font-weight: 600; }
  @keyframes pulse { 50% { box-shadow: 0 0 0 4px rgb(138 75 20 / 25%); } }
  @media (prefers-reduced-motion: reduce) { .role.working { animation: none; } }
  .usage { border-collapse: collapse; width: 100%; font-size: .85rem; margin: .5rem 0; }
  .usage th, .usage td { border-bottom: 1px solid var(--line); padding: .25rem .4rem; text-align: left; }
  .messages { list-style: none; padding: 0; max-height: 60vh; overflow: auto; }
  .message { background: #fff; border-left: 4px solid var(--line); padding: .4rem .6rem; margin: .4rem 0; }
  .message.planner { border-left-color: #3f6e8c; } .message.painter { border-left-color: #8a4b14; }
  .message.critic { border-left-color: #4d7a3a; }
  .message .who { font-weight: 600; margin: 0 0 .2rem; }
  .message ul { margin: 0; padding-left: 1.1rem; font-size: .9rem; }
  .versions ol { list-style: none; padding: 0; display: flex; flex-wrap: wrap; gap: .75rem; }
  .versions li { display: flex; flex-direction: column; gap: .25rem; }
  .version { display: flex; flex-direction: column; gap: .25rem; padding: .25rem; background: #fff;
    border: 2px solid var(--line); border-radius: 4px; cursor: pointer; font-size: .85rem; }
  .version[aria-pressed="true"] { border-color: var(--ink); }
  .version img { width: 140px; height: auto; }
  .note { display: flex; flex-wrap: wrap; gap: .5rem; align-items: flex-end; }
  .note input { min-width: 18rem; }
  .export { grid-area: export; background: #fff; border: 1px solid var(--line); border-radius: 6px;
    padding: .5rem .75rem; }
  .export summary { cursor: pointer; font-weight: 600; }
  .export fieldset { border: 1px solid var(--line); margin: .5rem 0; display: flex; flex-wrap: wrap;
    gap: .5rem 1rem; align-items: center; }
  .export .warn, .feedback .warn { color: #8a3b14; }
  .feedback { grid-area: feedback; background: #fff; border: 1px solid var(--line);
    border-radius: 6px; padding: .5rem .75rem; display: grid; gap: .5rem; }
  .feedback label { display: flex; gap: .5rem; align-items: center; }
  .feedback .buttons { display: flex; gap: .5rem; flex-wrap: wrap; }
  .blind .side-by-side { display: grid; grid-template-columns: 1fr 1fr; gap: .75rem; }
  .blind img { width: 100%; height: auto; border: 1px solid var(--line); }
  .ui-feedback { margin-left: auto; } .ui-feedback summary { cursor: pointer; color: var(--accent); }
  .ui-feedback textarea { display: block; width: 18rem; min-height: 4rem; margin: .25rem 0; }
  .warn { color: #8a3b14; }
  .examples { list-style: none; padding: 0; display: grid; gap: 1rem;
    grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr)); }
  .examples article { background: #fff; border: 1px solid var(--line); border-radius: 6px;
    padding: .75rem; display: grid; gap: .25rem; }
  .examples img { width: 100%; height: auto; border: 1px solid var(--line); }
  .examples h2 { margin: .25rem 0 0; font-size: 1.05rem; }
  .example-start { margin-top: 1.5rem; display: grid; gap: .5rem; max-width: 48rem; }
  .example-start textarea { display: block; width: 100%; min-height: 4rem; }
  .example-start pre { background: #fff; border: 1px solid var(--line); padding: .5rem;
    white-space: pre-wrap; word-break: break-all; }
  .buttons { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
  .start form { display: grid; grid-template-columns: minmax(0, 1fr); gap: .75rem; max-width: 48rem; }
  .start label { display: flex; flex-direction: column; gap: .2rem; }
  .start label.check { flex-direction: row; align-items: center; gap: .5rem; }
  .start textarea { width: 100%; min-height: 4rem; font: inherit; }
  .start fieldset { border: 1px solid var(--line); display: grid; grid-template-columns: minmax(0, 1fr);
    gap: .5rem; min-width: 0; }
  .start details { display: grid; gap: .5rem; } .start summary { cursor: pointer; }
  .start .source img { max-width: 320px; width: 100%; height: auto; }
  .start .cost { background: #fff; border: 1px solid var(--line); border-radius: 6px; padding: .5rem .75rem; }
  .start button.download { border: 0; cursor: pointer; justify-self: start; }
  .start button:disabled { opacity: .5; cursor: not-allowed; }
  .paint-control { grid-area: control; background: #fff; border: 2px solid var(--accent);
    border-radius: 6px; padding: .5rem .75rem; display: grid; gap: .5rem; }
  .paint-control code { background: var(--paper); padding: .1rem .3rem; overflow-wrap: anywhere; }
  .question h2 { margin-top: .25rem; } .question textarea { width: 100%; min-height: 3rem; font: inherit; }
  .question label { display: flex; flex-direction: column; gap: .25rem; align-items: flex-start; }
  .question button.download { border: 0; cursor: pointer; }
  .swatch { display: inline-block; padding: 0 .4rem; margin-right: .25rem; color: #fff;
    text-shadow: 0 0 2px #000; font-size: .8rem; border: 1px solid var(--line); }
  .branch-link { font-size: .85rem; }
  .preview { margin: .5rem 0; } .preview img { max-width: 480px; width: 100%; height: auto; }
  .checker img { background: repeating-conic-gradient(#ddd 0 25%, #fff 0 50%) 0 0 / 16px 16px; }
  .download { display: inline-block; padding: .4rem 1rem; background: var(--ink); color: #fff;
    border-radius: 4px; text-decoration: none; }
  @media (max-width: 900px) {
    .atelier { grid-template-columns: 1fr; grid-template-areas: "status" "control" "picture" "roles" "versions" "note" "feedback" "export"; }
    .side-by-side { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<div id="app"></div>
<script type="module" src="./main.js"></script>
</body>
</html>
`;

/** Reads a small request body; rejects anything over `limit` bytes. */
function readBody(req: import("node:http").IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** Bundles a page script for the browser. */
async function bundle(entry: string): Promise<string> {
  const { build } = await import("esbuild");
  const out = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    jsx: "automatic",
    jsxImportSource: "preact",
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
    logLevel: "warning",
  });
  const file = out.outputFiles[0];
  if (file === undefined) throw new Error(`esbuild produced no output for ${entry}`);
  return file.text;
}

/** Bundles the watch page script for the browser. */
export function buildWatchScript(): Promise<string> {
  return bundle("./page.ts");
}

/** Bundles the history and atelier pages of gaka serve for the browser. */
export function buildAppScript(): Promise<string> {
  return bundle("./app/main.tsx");
}

/** The most recently changed run directory under runsDir, if any. */
export function newestRun(runsDir: string): string | undefined {
  if (!existsSync(runsDir)) return undefined;
  let best: { dir: string; mtime: number } | undefined;
  for (const name of readdirSync(runsDir)) {
    const dir = join(runsDir, name);
    const st = statSync(dir);
    if (!st.isDirectory()) continue;
    const mtime = runTime(dir);
    if (best === undefined || mtime > best.mtime) best = { dir, mtime };
  }
  return best?.dir;
}

export interface WatchOptions {
  /** A fixed run directory. Without it, the server follows the newest run under runsDir. */
  runDir?: string;
  runsDir: string;
  port: number;
  /** Where the worked examples of briefs are (P4). Default config/examples. */
  examplesDir?: string;
  /** Where small pictures, drawn examples and the parts of records are kept. Default .cache/gaka. */
  cacheDir?: string;
  /** Lets the pages start runs (P3). Only gaka serve does; gaka watch follows one. */
  paint?: boolean;
  /** The environment runs started from the pages get. Default process.env. */
  env?: NodeJS.ProcessEnv;
}

export interface WatchServer {
  url: string;
  server: Server;
  close: () => Promise<void>;
}

export async function startWatchServer(opts: WatchOptions): Promise<WatchServer> {
  const [script, appScript] = await Promise.all([buildWatchScript(), buildAppScript()]);
  let port = opts.port;
  const paints = opts.paint
    ? new PaintRuns({ runsDir: opts.runsDir, ...(opts.env ? { env: opts.env } : {}) })
    : undefined;
  const kept = new KeptFiles(opts.cacheDir);
  const runs = new Runs(opts.runsDir, kept);
  const examplesDir = opts.examplesDir ?? EXAMPLES_DIR;
  const readExamples = exampleReader(examplesDir);
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, type: string, body: string | Buffer) => {
      res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
      res.end(body);
    };
    // The name first, before anything of the request is read.
    if (!isOwnHost(req.headers.host, port)) return send(403, "text/plain", "forbidden");
    let path: string;
    try {
      path = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      return send(400, "text/plain", "bad request");
    }
    const json = (status: number, value: unknown) =>
      send(status, "application/json; charset=utf-8", JSON.stringify(value));
    // An answer with its tag. The browser keeps it and asks each time whether it is still the same,
    // so a run painted again in the same folder shows at once, and nothing else is sent twice.
    const tagged = (tag: string) => {
      const headers = { etag: `"${tag}"`, "cache-control": "private, no-cache" };
      if (req.headers["if-none-match"] !== headers.etag) return headers;
      res.writeHead(304, headers);
      res.end();
      return undefined;
    };
    /** Answers with JSON that a page asks for again and again. */
    const sendState = (body: string) => {
      const headers = tagged(createHash("sha256").update(body).digest("hex"));
      if (headers === undefined) return;
      res.writeHead(200, { ...headers, "content-type": "application/json; charset=utf-8" });
      res.end(body);
    };
    // What fails later than this function is caught by nothing else, and would end the server.
    const later = (work: Promise<unknown>) => {
      work.catch((err: unknown) => {
        process.emitWarning(`gaka: request failed: ${String(err)}`);
        if (res.headersSent) res.destroy();
        else send(500, "text/plain", "internal error");
      });
    };
    const sendFile = (file: string) => {
      if (!existsSync(file)) return send(404, "text/plain", "not found");
      const ext = file.slice(file.lastIndexOf(".") + 1);
      const type = TYPES[ext] ?? "application/octet-stream";
      const { mtimeMs, size } = statSync(file);
      const headers = tagged(`${mtimeMs}-${size}`);
      if (headers === undefined) return;
      const data = readFileSync(file);
      res.writeHead(200, { ...headers, "content-type": type });
      res.end(data);
    };
    const sendKept = (image: KeptFile, otherwise: (err: unknown) => void) => {
      const headers = tagged(image.tag);
      if (headers === undefined) return;
      // A page that was left no longer waits for its pictures, so they need not be made.
      const gone = new AbortController();
      res.on("close", () => gone.abort());
      later(
        image
          .data(gone.signal)
          .then((data) => {
            res.writeHead(200, { ...headers, "content-type": image.type });
            res.end(data);
          })
          .catch((err: unknown) => {
            if (!gone.signal.aborted) otherwise(err);
          }),
      );
    };
    const size = imageSize(new URL(req.url ?? "/", "http://localhost").searchParams);
    // A note for a running run. Only these pages may send one: a JSON body makes a browser ask
    // before a cross-site post, which this server never allows, and an Origin header must name
    // this server.
    const fromThesePages = () => {
      const origin = req.headers.origin;
      return (
        (req.headers["content-type"] ?? "").startsWith("application/json") &&
        (origin === undefined || origin === `http://${req.headers.host}`)
      );
    };
    // A body read as JSON, then handled; a failure is answered with its reason.
    const withBody = (limit: number, handle: (body: unknown) => unknown) => {
      readBody(req, limit)
        .then((text) => handle(JSON.parse(text) as unknown))
        .catch((err: unknown) => {
          const status =
            err instanceof FeedbackRefused || err instanceof PaintRefused ? err.status : 400;
          const message = err instanceof Error ? err.message : String(err);
          if (!res.headersSent)
            send(status, "application/json", JSON.stringify({ error: message }));
        });
    };
    const postNote = (dir: string | undefined) => {
      if (!fromThesePages()) return send(403, "text/plain", "forbidden");
      const progressFile = dir === undefined ? undefined : join(dir, "progress.json");
      if (dir === undefined || progressFile === undefined || !existsSync(progressFile)) {
        return send(409, "application/json", JSON.stringify({ error: "実行が見つかりません" }));
      }
      const progress = JSON.parse(readFileSync(progressFile, "utf8")) as Progress;
      const { phase, runId } = progress;
      if (!isRunning(phase) || isAbandoned(progress, progressFile)) {
        return send(
          409,
          "application/json",
          JSON.stringify({ error: "この実行はもう終わっています" }),
        );
      }
      readBody(req, 4 * MAX_NOTE_CHARS + 256)
        .then((body) => {
          const { text, base, run } = JSON.parse(body) as Record<string, unknown>;
          // Version numbers only mean something within the run the page was showing.
          if (base !== undefined && run !== runId) {
            const error =
              "表示していた実行とは別の実行です。ページの絵が変わってから選んでください";
            return send(409, "application/json", JSON.stringify({ error }));
          }
          const note = base === undefined ? appendNote(dir, text) : appendRewind(dir, base, text);
          send(201, "application/json", JSON.stringify(note));
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          if (!res.headersSent) send(400, "application/json", JSON.stringify({ error: message }));
        });
    };
    if (path === "/notes" && req.method === "POST") {
      return postNote(opts.runDir ?? newestRun(opts.runsDir));
    }
    const runNotes = /^\/api\/runs\/([^/]+)\/notes$/.exec(path);
    if (runNotes !== null && req.method === "POST") {
      return postNote(findRun(opts.runsDir, segment(runNotes[1] ?? "")));
    }
    // A person's feedback on a finished run (P5), and on the pages themselves.
    const feedback = /^\/api\/runs\/([^/]+)\/feedback$/.exec(path);
    if (feedback !== null) {
      const name = segment(feedback[1] ?? "");
      if (req.method === "POST") {
        if (!fromThesePages()) return send(403, "text/plain", "forbidden");
        return withBody(4 * MAX_FEEDBACK_CHARS + 512, async (body) =>
          json(201, await postFeedback(runs, name, body)),
        );
      }
      if (req.method === "GET") {
        return later(
          runFeedback(runs, name).then((f) =>
            f === undefined ? json(404, { error: "実行が見つかりません" }) : json(200, f),
          ),
        );
      }
    }
    // Runs started from the pages (P3): one at a time, each in a child process.
    if (paints !== undefined && path.startsWith("/api/paint")) {
      if (req.method === "GET" && path === "/api/paint") {
        return sendState(JSON.stringify({ active: paints.state() ?? null }));
      }
      if (req.method === "GET" && path === "/api/paint/setup") {
        return json(200, paintSetupInfo(opts.env ?? process.env));
      }
      const act = {
        "/api/paint": (body: unknown) => json(201, paints.start(body)),
        "/api/paint/answer": (body: unknown) => json(200, paints.answer(body)),
        "/api/paint/stop": (body: unknown) => json(200, paints.stop(body)),
      }[path];
      if (req.method === "POST" && act !== undefined) {
        if (!fromThesePages()) return send(403, "text/plain", "forbidden");
        return withBody(16 * 1024, act);
      }
    }
    if (path === "/api/ui-feedback" && req.method === "POST") {
      if (!fromThesePages()) return send(403, "text/plain", "forbidden");
      return withBody(4 * MAX_FEEDBACK_CHARS + 512, (body) =>
        json(201, appendUiFeedback(opts.runsDir, body)),
      );
    }
    if (req.method !== "GET") return send(405, "text/plain", "method not allowed");
    if (path === "/") return send(200, "text/html; charset=utf-8", PAGE_HTML);
    if (path === "/main.js") return send(200, "text/javascript; charset=utf-8", script);
    if (path === "/app") {
      res.writeHead(308, { location: "/app/" });
      return res.end();
    }
    if (path === "/app/") return send(200, "text/html; charset=utf-8", APP_HTML);
    if (path === "/app/main.js") return send(200, "text/javascript; charset=utf-8", appScript);
    if (path === "/api/runs") {
      return later(runs.list().then((list) => sendState(JSON.stringify({ runs: list }))));
    }
    if (path === "/api/feedback") {
      return later(feedbackSummary(runs).then((f) => sendState(JSON.stringify(f))));
    }
    // Worked examples of briefs (P4). Choosing one fills in a brief; it never starts a run.
    if (path === "/api/examples") {
      const { examples, errors } = readExamples();
      return json(200, {
        examples: examples.map(({ painting: _p, drawnSha256: _h, ...rest }) => rest),
        errors,
      });
    }
    const exampleImage = /^\/api\/examples\/([^/]+)\/image$/.exec(path);
    if (exampleImage !== null) {
      const id = segment(exampleImage[1] ?? "");
      const hash = readExamples().hashes.get(id);
      if (hash === undefined) return send(404, "text/plain", "not found");
      if (size === null) return send(400, "text/plain", "no such size");
      return sendKept(kept.example(join(examplesDir, `${id}.json`), hash, size), (err) => {
        process.emitWarning(`gaka: cannot draw the example ${id}: ${String(err)}`);
        send(500, "text/plain", "cannot draw this example");
      });
    }
    const exportRoute =
      /^\/api\/runs\/([^/]+)\/versions\/(\d+)\/(export|export-info|preview)$/.exec(path);
    if (exportRoute !== null) {
      const [, name = "", number = "", what] = exportRoute;
      const dir = findRun(opts.runsDir, segment(name));
      if (dir === undefined) return json(404, { error: "実行が見つかりません" });
      const query = new URL(req.url ?? "/", "http://localhost").searchParams;
      const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
      if (what === "export-info") {
        try {
          return json(200, exportInfo(dir, Number(number), query.getAll("omit")));
        } catch (err) {
          return json(404, { error: message(err) });
        }
      }
      const preview = what === "preview";
      // A page that moved on (another version, other settings) closes the request: stop drawing.
      const stop = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) stop.abort();
      });
      runExport(dir, Number(number), query, preview, stop.signal)
        .then((file) => {
          res.writeHead(200, {
            "content-type": file.type,
            "cache-control": "no-store",
            ...(preview
              ? {}
              : {
                  "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
                }),
          });
          res.end(file.data);
        })
        .catch((err: unknown) => {
          if (!res.headersSent && !stop.signal.aborted) json(400, { error: message(err) });
        });
      return;
    }
    if (path.startsWith("/api/runs/")) {
      const name = segment(path.slice("/api/runs/".length));
      return later(
        runs
          .detail(name)
          .then((detail) =>
            detail === undefined ? json(404, { error: "実行が見つかりません" }) : sendState(detail),
          ),
      );
    }
    if (path.startsWith("/runs/")) {
      // /runs/<name>/<file>: a file of any run, for the history and a finished run's atelier.
      const [name = "", file = "", ...rest] = path.slice("/runs/".length).split("/");
      const dir = findRun(opts.runsDir, segment(name));
      const fileName = segment(file);
      if (dir === undefined || rest.length > 0 || !RUN_FILE.test(fileName))
        return send(404, "text/plain", "not found");
      const target = join(dir, fileName);
      if (size === undefined || !fileName.endsWith(".png") || !existsSync(target))
        return sendFile(target);
      if (size === null) return send(400, "text/plain", "no such size");
      // A picture that cannot be made small is still worth showing whole.
      return sendKept(kept.small(target, statSync(target), size), () => sendFile(target));
    }
    const font = (Object.keys(FONTS) as (keyof typeof FONTS)[]).find(
      (f) => path === `/fonts/${FONTS[f].file}`,
    );
    if (font !== undefined && existsSync(fontPath(font)))
      return send(200, "font/otf", readFileSync(fontPath(font)));
    const name = path.startsWith("/run/") ? path.slice("/run/".length) : "";
    if (!RUN_FILE.test(name)) return send(404, "text/plain", "not found");
    const dir = opts.runDir ?? newestRun(opts.runsDir);
    if (dir === undefined) return send(404, "text/plain", "not found");
    sendFile(join(dir, name));
  };
  const server = createServer((req, res) => {
    try {
      handle(req, res);
    } catch (err) {
      // One bad request or a run folder that changed while it was read must not end the server.
      process.emitWarning(`gaka: request failed: ${String(err)}`);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain", "cache-control": "no-store" });
        res.end("internal error");
      }
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, HOST, () => resolve());
  });
  port = (server.address() as AddressInfo).port;
  return {
    url: `http://${HOST}:${port}/`,
    server,
    // A run started from the pages stops at its next break when the server ends.
    close: async () => {
      kept.close();
      await Promise.all([
        paints?.close(),
        new Promise<void>((resolve) => server.close(() => resolve())),
      ]);
    },
  };
}
