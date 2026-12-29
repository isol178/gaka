// Exporting a version of a painting as PNG, JPEG or SVG (docs/plans/web-ui.md, P7). The picture is
// drawn again from its DSL, so a larger image is not blurred and a JPEG is compressed only once.
// Used by gaka export, which the local pages call as a child process.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Painting } from "@gaka/dsl";
import { renderImage } from "@gaka/renderer/node";
import { ExportError, type ExportRequest, exportSize, FORMATS, svgLosses } from "./export-plan.ts";
import type { IterationRecord, SessionRecord } from "./session.ts";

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

/** The versions a run has painted, by their iteration files. */
export function versionsIn(runDir: string): number[] {
  if (!existsSync(runDir)) return [];
  return readdirSync(runDir)
    .flatMap((f) => /^iter-(\d{2})\.json$/.exec(f)?.[1] ?? [])
    .map(Number)
    .sort((a, b) => a - b);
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
  const session = join(runDir, "session.json");
  const picked = existsSync(session)
    ? (JSON.parse(readFileSync(session, "utf8")) as SessionRecord).finalIteration
    : undefined;
  const wanted = version ?? picked ?? have.at(-1);
  if (wanted === undefined || !have.includes(wanted)) {
    throw new ExportError(
      wanted === undefined ? "この実行には、まだ絵がありません" : `反復 ${wanted} の絵はありません`,
    );
  }
  const file = join(runDir, `iter-${String(wanted).padStart(2, "0")}.json`);
  const it = JSON.parse(readFileSync(file, "utf8")) as IterationRecord;
  return { version: wanted, painting: it.painting };
}
