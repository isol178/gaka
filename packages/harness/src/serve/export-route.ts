// Exports for the local pages (docs/plans/web-ui.md, P7). The drawing runs in a child process, the
// same gaka export a person can run on the terminal (D21), so the pages keep answering meanwhile.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { exportableVersions, loadVersion } from "../export.ts";
import {
  FORMATS,
  type ImageFormat,
  MAX_LONG_SIDE,
  MIME,
  SCALES,
  svgLosses,
} from "../export-plan.ts";
import { REPO_ROOT } from "../paths.ts";

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));
const TSX = join(REPO_ROOT, "node_modules/.bin/tsx");

/** The long side of a preview, small enough to draw quickly. */
export const PREVIEW_LONG_SIDE = 480;

/** What the export panel needs to know about a version before anything is drawn. */
export interface ExportInfo {
  version: number;
  versions: number[];
  canvas: { width: number; height: number };
  /** Back to front, so the first one is the usual background. */
  layers: string[];
  /** What an SVG would not keep, with the layers left out as asked. */
  svgLosses: string[];
  maxLongSide: number;
  scales: readonly number[];
  formats: readonly ImageFormat[];
}

export function exportInfo(runDir: string, version: number, omit: string[]): ExportInfo {
  const { painting } = loadVersion(runDir, version);
  return {
    version,
    versions: exportableVersions(runDir),
    canvas: { width: painting.canvas.width, height: painting.canvas.height },
    layers: painting.layers.map((l) => l.id),
    svgLosses: svgLosses(painting, omit),
    maxLongSide: MAX_LONG_SIDE,
    scales: SCALES,
    formats: FORMATS,
  };
}

export interface ExportFile {
  data: Buffer;
  type: string;
  fileName: string;
}

/**
 * Reads the query of an export request as gaka export's arguments. A preview takes the same
 * settings, drawn at the size asked for and then made small (--fit), so it shows how that size
 * looks. An SVG is previewed as a PNG of the same size.
 */
export function exportArgs(query: URLSearchParams, preview: boolean): string[] {
  const args: string[] = [];
  const pass = (key: string) => {
    const v = query.get(key);
    if (v !== null && v !== "") args.push(`--${key}`, v);
  };
  const format = query.get("format");
  if (preview && format === "svg") args.push("--format", "png");
  else pass("format");
  for (const key of ["scale", "width", "height", "quality"]) pass(key);
  if (query.get("transparent") === "1") {
    args.push("--transparent");
    for (const layer of query.getAll("omit")) args.push("--omit", layer);
  }
  if (preview) args.push("--fit", String(PREVIEW_LONG_SIDE));
  return args;
}

/** Exports drawn at once; the others wait their turn, so quick changes do not pile up. */
export const MAX_EXPORTS = 2;
let running = 0;
const waiting: (() => void)[] = [];

async function turn(signal: AbortSignal | undefined): Promise<() => void> {
  if (running >= MAX_EXPORTS) {
    await new Promise<void>((go, stop) => {
      const next = () => {
        signal?.removeEventListener("abort", gone);
        go();
      };
      const gone = () => {
        const i = waiting.indexOf(next);
        if (i >= 0) waiting.splice(i, 1);
        stop(new Error("書き出しを取りやめました"));
      };
      if (signal?.aborted) return gone();
      signal?.addEventListener("abort", gone, { once: true });
      waiting.push(next);
    });
  }
  running++;
  return () => {
    running--;
    waiting.shift()?.();
  };
}

/**
 * Runs gaka export in a child process and reads the file it wrote. Rejects with its message. The
 * signal stops it, while it waits or draws, when the page no longer wants the picture.
 */
export async function runExport(
  runDir: string,
  version: number,
  query: URLSearchParams,
  preview: boolean,
  signal?: AbortSignal,
): Promise<ExportFile> {
  const args = exportArgs(query, preview);
  const done = await turn(signal);
  const dir = mkdtempSync(join(tmpdir(), "gaka-export-"));
  const out = join(dir, "image");
  const cmd = [
    CLI,
    "export",
    runDir,
    "--version",
    String(version),
    ...args,
    "--out",
    out,
    "--json",
  ];
  return new Promise<ExportFile>((resolve, reject) => {
    execFile(
      TSX,
      cmd,
      { encoding: "utf8", timeout: 120_000, ...(signal !== undefined ? { signal } : {}) },
      (err, stdout, stderr) => {
        try {
          if (err !== null) {
            const message = stderr.trim().replace(/^gaka export: /, "");
            reject(new Error(message || err.message));
            return;
          }
          const result = JSON.parse(stdout) as { name: string; format: ImageFormat };
          resolve({ data: readFileSync(out), type: MIME[result.format], fileName: result.name });
        } catch (e) {
          reject(e);
        } finally {
          rmSync(dir, { recursive: true, force: true });
          done();
        }
      },
    );
  });
}
