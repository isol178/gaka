import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./paths.ts";
import type { GakaVersion } from "./version.ts";

/** What decides how a painting comes out. Changes elsewhere, such as docs, do not count as dirty. */
const CODE = ["packages", "observer", "config/models"];

/** The version and commit of this checkout. Only recorded: nothing that is painted depends on it. */
export function readGakaVersion(root = REPO_ROOT): GakaVersion {
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    version: string;
  };
  // Inside a git hook, GIT_DIR and the like would point at another repository or index.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
  );
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: root, env, encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : undefined;
  };
  const commit = git("rev-parse", "HEAD");
  if (commit === undefined) return { version };
  return {
    version,
    commit,
    ...(git("status", "--porcelain", "--", ...CODE) ? { dirty: true } : {}),
  };
}
