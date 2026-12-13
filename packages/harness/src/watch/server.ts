// gaka watch: a small local web server that shows a run while it is being painted (roadmap item 2).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Files of a run directory the page may read. Anything else is refused. */
const RUN_FILE = /^(progress\.json|latest\.json|latest\.png|recap\.md|iter-\d{2}\.(png|json))$/;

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
  canvas { display: block; max-width: 100%; height: auto; margin: 1rem 0; background: #fff;
    box-shadow: 0 2px 12px rgb(0 0 0 / 15%); }
  #iterations { display: flex; flex-wrap: wrap; gap: .5rem; }
  #iterations img { width: 160px; height: auto; box-shadow: 0 1px 6px rgb(0 0 0 / 15%); }
</style>
</head>
<body>
<header>
  <p id="brief"></p>
  <p id="phase">接続しています</p>
  <p id="scores"></p>
</header>
<canvas id="canvas" width="1024" height="768"></canvas>
<p id="stroke"></p>
<div id="iterations"></div>
<script type="module" src="./main.js"></script>
</body>
</html>
`;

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
  /** Defaults to 127.0.0.1, so the page is only reachable from this computer. */
  host?: string;
}

export interface WatchServer {
  url: string;
  server: Server;
  close: () => Promise<void>;
}

export async function startWatchServer(opts: WatchOptions): Promise<WatchServer> {
  const script = await buildWatchScript();
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const send = (status: number, type: string, body: string | Buffer) => {
      res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
      res.end(body);
    };
    if (req.method !== "GET") return send(405, "text/plain", "method not allowed");
    if (path === "/") return send(200, "text/html; charset=utf-8", PAGE_HTML);
    if (path === "/main.js") return send(200, "text/javascript; charset=utf-8", script);
    const name = path.startsWith("/run/") ? path.slice("/run/".length) : "";
    if (!RUN_FILE.test(name)) return send(404, "text/plain", "not found");
    const dir = opts.runDir ?? newestRun(opts.runsDir);
    const file = dir === undefined ? undefined : join(dir, name);
    if (file === undefined || !existsSync(file)) return send(404, "text/plain", "not found");
    const ext = name.slice(name.lastIndexOf(".") + 1);
    send(200, TYPES[ext] ?? "application/octet-stream", readFileSync(file));
  });
  const host = opts.host ?? "127.0.0.1";
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, host, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${host}:${port}/`,
    server,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
