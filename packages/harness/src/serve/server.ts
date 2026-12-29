// The local web server behind gaka watch (roadmap item 2) and the pages to come for gaka serve
// (docs/plans/web-ui.md). It listens on 127.0.0.1 only and answers only to this computer's names.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FONTS } from "@gaka/renderer";
import { fontPath } from "@gaka/renderer/node";
import { appendNote, appendRewind, MAX_NOTE_CHARS } from "../notes.ts";
import type { Progress } from "../progress.ts";
import { isRunning } from "../rewind.ts";
import { findRun, isAbandoned, listRuns, RUN_FILE, readRun } from "./runs.ts";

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
  <button type="submit">送る</button>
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

/** Bundles the watch page script for the browser. */
export async function buildWatchScript(): Promise<string> {
  const { build } = await import("esbuild");
  const out = await build({
    entryPoints: [fileURLToPath(new URL("./page.ts", import.meta.url))],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
    logLevel: "warning",
  });
  const file = out.outputFiles[0];
  if (file === undefined) throw new Error("esbuild produced no output for the watch page");
  return file.text;
}

/** The most recently changed run directory under runsDir, if any. */
export function newestRun(runsDir: string): string | undefined {
  if (!existsSync(runsDir)) return undefined;
  let best: { dir: string; mtime: number } | undefined;
  for (const name of readdirSync(runsDir)) {
    const dir = join(runsDir, name);
    const st = statSync(dir);
    if (!st.isDirectory()) continue;
    const progress = join(dir, "progress.json");
    const mtime = existsSync(progress) ? statSync(progress).mtimeMs : st.mtimeMs;
    if (best === undefined || mtime > best.mtime) best = { dir, mtime };
  }
  return best?.dir;
}

export interface WatchOptions {
  /** A fixed run directory. Without it, the server follows the newest run under runsDir. */
  runDir?: string;
  runsDir: string;
  port: number;
}

export interface WatchServer {
  url: string;
  server: Server;
  close: () => Promise<void>;
}

export async function startWatchServer(opts: WatchOptions): Promise<WatchServer> {
  const script = await buildWatchScript();
  let port = opts.port;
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
    const sendFile = (file: string) => {
      if (!existsSync(file)) return send(404, "text/plain", "not found");
      const ext = file.slice(file.lastIndexOf(".") + 1);
      send(200, TYPES[ext] ?? "application/octet-stream", readFileSync(file));
    };
    if (path === "/notes" && req.method === "POST") {
      // Only this page may send notes: a JSON body makes a browser ask before a cross-site post,
      // which this server never allows, and an Origin header must name this server.
      const origin = req.headers.origin;
      if (
        !(req.headers["content-type"] ?? "").startsWith("application/json") ||
        (origin !== undefined && origin !== `http://${req.headers.host}`)
      ) {
        return send(403, "text/plain", "forbidden");
      }
      const dir = opts.runDir ?? newestRun(opts.runsDir);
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
      return;
    }
    if (req.method !== "GET") return send(405, "text/plain", "method not allowed");
    if (path === "/") return send(200, "text/html; charset=utf-8", PAGE_HTML);
    if (path === "/main.js") return send(200, "text/javascript; charset=utf-8", script);
    if (path === "/api/runs") return json(200, { runs: listRuns(opts.runsDir) });
    if (path.startsWith("/api/runs/")) {
      const run = readRun(opts.runsDir, segment(path.slice("/api/runs/".length)));
      return run === undefined ? json(404, { error: "実行が見つかりません" }) : json(200, run);
    }
    if (path.startsWith("/runs/")) {
      // /runs/<name>/<file>: a file of any run, for the history and a finished run's atelier.
      const [name = "", file = "", ...rest] = path.slice("/runs/".length).split("/");
      const dir = findRun(opts.runsDir, segment(name));
      const fileName = segment(file);
      if (dir === undefined || rest.length > 0 || !RUN_FILE.test(fileName))
        return send(404, "text/plain", "not found");
      return sendFile(join(dir, fileName));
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
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
