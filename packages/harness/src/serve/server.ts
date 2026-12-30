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
import { APP_STYLE } from "./style.ts";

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
<style>${APP_STYLE}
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
    // Its painting with every line, for the page to replay how it was painted.
    const examplePainting = /^\/api\/examples\/([^/]+)\/painting$/.exec(path);
    if (examplePainting !== null) {
      const id = segment(examplePainting[1] ?? "");
      const hash = readExamples().hashes.get(id);
      if (hash === undefined) return json(404, { error: "作例が見つかりません" });
      return sendKept(kept.examplePainting(join(examplesDir, `${id}.json`), hash), (err) => {
        process.emitWarning(`gaka: cannot read the example ${id}: ${String(err)}`);
        json(500, { error: "この作例は再生できません" });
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
