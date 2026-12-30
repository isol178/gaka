// Exporting a version of a painting as PNG, JPEG or SVG (docs/plans/web-ui.md, P7). The picture is
// drawn again from its DSL, so a larger image is not blurred and a JPEG is compressed only once.
// Used by gaka export, which the local pages call as a child process.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Painting } from "@gaka/dsl";
import { renderImage } from "@gaka/renderer/node";
import { ExportError, type ExportRequest, exportSize, FORMATS, svgLosses } from "./export-plan.ts";
import type { Progress } from "./progress.ts";
import { isRunning } from "./rewind.ts";
import type { IterationRecord, ParentRef, SessionRecord } from "./session.ts";

export interface ExportResult {
  data: Buffer;
  width: number;
  height: number;
  /** For SVG: what it does not keep as it is. */
  warnings: string[];
}

/** Checks a request against the painting and draws the image. Throws ExportError for a bad one. */
export function exportImage(p: Painting, req: ExportRequest): ExportResult {
  if (!FORMATS.includes(req.format)) {
    throw new ExportError(`形式は ${FORMATS.join("、")} のどれかです`);
  }
  const omit = req.omit ?? [];
  if (req.format === "jpeg" && (req.transparent || omit.length > 0)) {
    throw new ExportError("JPEG は背景を透過できません。PNG か SVG を選んでください");
  }
  if (omit.length > 0 && !req.transparent) {
    throw new ExportError("レイヤーを外すのは、背景を透過するときだけです");
  }
  const missing = omit.filter((id) => !p.layers.some((l) => l.id === id));
  if (missing.length > 0) throw new ExportError(`そのレイヤーはありません: ${missing.join(", ")}`);
  if (omit.length >= p.layers.length) throw new ExportError("すべてのレイヤーは外せません");
  if (
    req.quality !== undefined &&
    (req.format !== "jpeg" ||
      !Number.isInteger(req.quality) ||
      req.quality < 1 ||
      req.quality > 100)
  ) {
    throw new ExportError("画質は JPEG だけで、1 から 100 の整数で指定してください");
  }
  const size = exportSize(p.canvas, req);
  const data = renderImage(p, {
    format: req.format,
    ...size,
    ...(req.quality !== undefined ? { quality: req.quality } : {}),
    ...(req.transparent ? { background: false, omit } : {}),
  });
  return { data, ...size, warnings: req.format === "svg" ? svgLosses(p, omit) : [] };
}

/**
 * The versions a run has painted, by their iteration files. A folder painted in again still holds
 * the files of the earlier run, so only those of the newest run count: up to the iterations its
 * progress.json has finished, or, without one, those its session.json has.
 */
export function versionsIn(runDir: string): number[] {
  if (!existsSync(runDir)) return [];
  const files = readdirSync(runDir)
    .flatMap((f) => /^iter-(\d{2})\.json$/.exec(f)?.[1] ?? [])
    .map(Number)
    .sort((a, b) => a - b);
  const progress = readJson<Progress>(join(runDir, "progress.json"));
  if (Array.isArray(progress?.scores)) return files.filter((n) => n <= progress.scores.length);
  const record = readJson<SessionRecord>(join(runDir, "session.json"));
  if (Array.isArray(record?.iterations)) {
    const kept = new Set(record.iterations.map((it) => it.index));
    return files.filter((n) => kept.has(n));
  }
  return files;
}

/** The record of the run now in the folder: none while a new run paints over an earlier one's. */
function recordOf(runDir: string): SessionRecord | undefined {
  const progress = readJson<Progress>(join(runDir, "progress.json"));
  return isRunning(progress?.phase)
    ? undefined
    : readJson<SessionRecord>(join(runDir, "session.json"));
}

function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

/**
 * The folder of the run a branched run started from. A parent reference keeps the path as it was
 * given, which may be relative to where gaka ran, so a run of that name beside this one counts too.
 */
function parentDir(runDir: string, parent: ParentRef): string | undefined {
  const ways = [resolve(parent.run), join(dirname(resolve(runDir)), basename(parent.run))];
  return ways.find((d) => existsSync(d) && resolve(d) !== resolve(runDir));
}

/**
 * Version 0 of a branched run: the earlier run's picture it started from, which this run's files
 * do not hold. From the record's finished painting when 0 was picked as finished, else from the
 * earlier run. Undefined when neither can be read.
 */
function originOf(runDir: string, depth = 0): Painting | undefined {
  const record = recordOf(runDir);
  if (record?.finalIteration === 0 && record.finalPainting !== undefined) {
    return record.finalPainting;
  }
  const parent = record?.parent ?? readJson<Progress>(join(runDir, "progress.json"))?.parent;
  if (parent === undefined || depth > 8) return undefined;
  const dir = parentDir(runDir, parent);
  if (dir === undefined) return undefined;
  if (parent.iteration === 0) return originOf(dir, depth + 1);
  const file = join(dir, `iter-${String(parent.iteration).padStart(2, "0")}.json`);
  return readJson<IterationRecord>(file)?.painting;
}

/** The versions that can be exported: those painted, and 0 when the run branched from one. */
export function exportableVersions(runDir: string): number[] {
  const have = versionsIn(runDir);
  return originOf(runDir) === undefined ? have : [0, ...have];
}

/**
 * The painting of one version of a run. Without a version: the one a person picked as finished,
 * else the newest.
 */
export function loadVersion(
  runDir: string,
  version?: number,
): { version: number; painting: Painting } {
  const have = versionsIn(runDir);
  const picked = recordOf(runDir)?.finalIteration;
  const wanted = version ?? picked ?? have.at(-1);
  if (wanted === 0) {
    const origin = originOf(runDir);
    if (origin !== undefined) return { version: 0, painting: origin };
    throw new ExportError(
      "反復 0 は分岐元の絵ですが、分岐元の実行が見つからないので書き出せません",
    );
  }
  if (wanted === undefined || !have.includes(wanted)) {
    throw new ExportError(
      wanted === undefined ? "この実行にはまだ絵がありません" : `反復 ${wanted} の絵はありません`,
    );
  }
  const file = join(runDir, `iter-${String(wanted).padStart(2, "0")}.json`);
  const it = JSON.parse(readFileSync(file, "utf8")) as IterationRecord;
  return { version: wanted, painting: it.painting };
}

/**
 * The pictures of a run one after another, up to a version: how the painting came to be. A branched
 * run begins with the picture it started from, which it did not paint, when that can be found.
 */
export function loadVersionsUpTo(
  runDir: string,
  version: number,
): { version: number; painting: Painting }[] {
  return exportableVersions(runDir)
    .filter((v) => v <= version)
    .map((v) => loadVersion(runDir, v));
}
