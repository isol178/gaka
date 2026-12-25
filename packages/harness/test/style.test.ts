import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkStyle,
  findStyleFile,
  imitationLines,
  loadStyle,
  MAX_STYLE_CHARS,
  REPO_ROOT,
  renderRecap,
  runSession,
  ScriptedAdapter,
  type StyleMemo,
  withStyle,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "gaka-style-"));
  dirs.push(d);
  return d;
}

const MEMO: StyleMemo = {
  source: "GAKA.md",
  text: "- Muted, cool palette; no pure black\n- Soft glazes over hard edges",
};

describe("the style memo", () => {
  it("leaves a prompt exactly as it was when there is no memo", () => {
    expect(withStyle("Paint a lake.", undefined)).toBe("Paint a lake.");
    const styled = withStyle("Paint a lake.", MEMO);
    expect(styled.startsWith("Paint a lake.\n\nStyle memo from the person")).toBe(true);
    expect(styled).toContain("Do not imitate any named artist or existing work");
    expect(styled.endsWith(MEMO.text)).toBe(true);
  });

  it("catches the explicit ways of asking to imitate an artist or a work", () => {
    const text = [
      "Paint in the style of a famous painter",
      "inspired by a well-known series",
      "有名な画家の画風で",
      "あの絵みたいな作風",
      "名画のような絵を再現して",
      "水彩のようなタッチ",
      "和風の配色、黒は使わない",
      "warm palette, short strokes",
    ].join("\n");
    expect(imitationLines(text).map((l) => l.line)).toEqual([1, 2, 3, 4, 5]);
  });

  it("refuses an empty, overlong or imitating memo with the line to change", () => {
    expect(() => checkStyle({ source: "m", text: "  " })).toThrow(/empty/);
    expect(() => checkStyle({ source: "m", text: "x".repeat(MAX_STYLE_CHARS + 1) })).toThrow(
      /longer than/,
    );
    expect(() =>
      checkStyle({ source: "m", text: "cool palette\nin the style of someone" }),
    ).toThrow(/line 2: in the style of someone/);
    expect(checkStyle({ source: "m", text: `  ${MEMO.text}\n` }).text).toBe(MEMO.text);
  });

  it("finds the nearest GAKA.md above a run folder", () => {
    const base = tempDir();
    const runs = join(base, "project", "runs", "2026-12-13");
    mkdirSync(runs, { recursive: true });
    expect(findStyleFile(runs)).toBeUndefined();
    writeFileSync(join(base, "GAKA.md"), "outer");
    writeFileSync(join(base, "project", "GAKA.md"), MEMO.text);
    expect(findStyleFile(runs)).toBe(join(base, "project", "GAKA.md"));
    expect(loadStyle(join(base, "project", "GAKA.md")).text).toBe(MEMO.text);
    expect(() => loadStyle(join(base, "nope.md"))).toThrow(/does not exist/);
  });
});

describe("the style memo in a session", () => {
  const c = cassette("landscape-planned");
  const run = (style?: StyleMemo) => {
    const planner = new ScriptedAdapter(profile("scripted"), c.planner ?? []);
    const painter = new ScriptedAdapter(profile("scripted"), c.painter);
    const critic = new ScriptedAdapter(profile("scripted"), c.critic);
    const done = runSession({
      brief: "A quiet mountain lake at dawn",
      canvas: CANVAS,
      planner,
      painter,
      critic,
      maxIterations: 4,
      maxRetries: 2,
      observation: "B",
      imageTokenBudget: 10_000,
      ...(style ? { style } : {}),
    });
    return { done, planner, painter, critic };
  };

  it("goes to every Planner, Painter and Critic request, and is recorded", async () => {
    const styled = run(MEMO);
    const record = await styled.done;
    expect(record.status).toBe("done");
    expect(record.style).toEqual(MEMO);
    for (const req of [...styled.planner.requests, ...styled.painter.requests]) {
      expect(req.prompt).toContain(MEMO.text);
    }
    expect(styled.critic.requests.length).toBeGreaterThan(0);
    for (const req of styled.critic.requests) {
      expect(req.prompt).toContain("never ask for a change that goes against it");
      expect(req.prompt.endsWith(MEMO.text)).toBe(true);
    }
    expect(renderRecap(record)).toContain("- 画風メモ: `GAKA.md`");

    const plain = run();
    const plainRecord = await plain.done;
    expect(plainRecord).not.toHaveProperty("style");
    const block = withStyle("", MEMO);
    expect(styled.painter.requests.map((r) => r.prompt.replace(block, ""))).toEqual(
      plain.painter.requests.map((r) => r.prompt),
    );
  });
});

describe("gaka paint --style", () => {
  const cli = (...args: string[]) =>
    spawnSync(
      join(REPO_ROOT, "node_modules/.bin/tsx"),
      [
        join(REPO_ROOT, "packages/harness/src/cli.ts"),
        "paint",
        "--brief",
        "x",
        "--painter",
        "scripted",
        "--critic",
        "scripted",
        "--out",
        join(tempDir(), "run"),
        ...args,
      ],
      { encoding: "utf8" },
    );

  it("refuses a memo that asks to imitate, and --style with --no-style", () => {
    const file = join(tempDir(), "style.md");
    writeFileSync(file, "inspired by a famous painter");
    const r = cli("--style", file);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("imitate");
    expect(cli("--style", file, "--no-style").status).toBe(2);
  });
});
