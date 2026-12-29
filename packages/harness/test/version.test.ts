import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readGakaVersion,
  renderRecap,
  runSession,
  ScriptedAdapter,
  versionLabel,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const commit = "69a8fcf".padEnd(40, "0");

describe("which Gaka painted a run", () => {
  it("reads the version and commit, and notes code that is in no commit", () => {
    const root = mkdtempSync(join(tmpdir(), "gaka-version-"));
    dirs.push(root);
    writeFileSync(join(root, "package.json"), '{ "version": "0.1.0" }');
    expect(readGakaVersion(root)).toEqual({ version: "0.1.0" });
    // A git hook sets GIT_DIR and the like, which would point these commands at the real repository.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
    );
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: root,
        env,
        encoding: "utf8",
      }).trim();
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "--no-gpg-sign", "-m", "x");
    const head = git("rev-parse", "HEAD");
    writeFileSync(join(root, "notes.md"), "not code");
    expect(readGakaVersion(root)).toEqual({ version: "0.1.0", commit: head });
    mkdirSync(join(root, "packages"));
    writeFileSync(join(root, "packages/new.ts"), "");
    expect(readGakaVersion(root)).toEqual({ version: "0.1.0", commit: head, dirty: true });
  });

  it("shows it, and says when it is before a release or not known", () => {
    expect(versionLabel({ version: "0.1.0", commit })).toBe("0.1.0（69a8fcf）");
    expect(versionLabel({ version: "0.0.0", commit, dirty: true })).toBe(
      "リリース前（69a8fcf、未コミットの変更あり）",
    );
    expect(versionLabel(undefined)).toBe("記録なし");
  });

  it("keeps it in the record and the recap, and shows it to no model", async () => {
    const c = cassette("landscape-planned");
    const p = profile("scripted");
    const roles = [c.planner ?? [], c.painter, c.critic].map((t) => new ScriptedAdapter(p, t));
    const [planner, painter, critic] = roles as [ScriptedAdapter, ScriptedAdapter, ScriptedAdapter];
    const record = await runSession({
      brief: "A quiet mountain lake at dawn",
      canvas: CANVAS,
      planner,
      painter,
      critic,
      maxIterations: 3,
      maxRetries: 2,
      observation: "B",
      imageTokenBudget: 4000,
      gaka: { version: "0.1.0", commit },
    });
    expect(record.gaka).toEqual({ version: "0.1.0", commit });
    expect(renderRecap(record)).toContain("- Gaka: 0.1.0（69a8fcf）");
    for (const r of roles.flatMap((a) => a.requests)) {
      expect(`${r.system}${r.prompt}`).not.toContain("69a8fcf");
    }
  });
});
