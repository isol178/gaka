import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../src/index.ts";

let bin: string;
beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "gaka-setup-"));
});
afterEach(() => rmSync(bin, { recursive: true, force: true }));

/** A command that only writes down how it was called, and does `then`. */
function fake(name: string, then = ""): void {
  const body = `#!/bin/sh\necho "${name} $*" >> "${bin}/calls"\n${then}\n`;
  writeFileSync(join(bin, name), body, { mode: 0o755 });
}
/** Homebrew: what it installs is there afterwards. */
const brew = () =>
  fake("brew", `/bin/cp "${bin}/brew" "${bin}/$2"\nprintf '#!/bin/sh\\n' > "${bin}/$2"`);

/** Runs the script where only the fake commands are found, with these answers to its questions. */
function setup(answers = "", ...args: string[]) {
  const { status, stdout, stderr } = spawnSync(
    "/bin/bash",
    [join(REPO_ROOT, "scripts/setup.sh"), ...args],
    { env: { PATH: bin }, input: answers, encoding: "utf8" },
  );
  const log = join(bin, "calls");
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { status, out: stdout + stderr, calls: calls.filter((c) => !c.startsWith("node")) };
}

describe.skipIf(process.platform === "win32")("scripts/setup.sh", () => {
  const node = (version: string) => fake("node", `echo ${version}`);

  it("goes on to pnpm bootstrap when every tool is there", () => {
    node("v22.18.0");
    for (const tool of ["pnpm", "uv", "ffmpeg"]) fake(tool);
    const { status, calls } = setup();
    expect(status).toBe(0);
    expect(calls).toEqual(["pnpm bootstrap"]);
  });

  it("installs with Homebrew only what it gets a yes for, and goes on without ffmpeg", () => {
    node("v24.1.0");
    fake("pnpm");
    brew();
    const { status, out, calls } = setup("y\nn\n");
    expect(calls).toEqual(["brew install uv", "pnpm bootstrap"]);
    expect(out).toContain("brew install ffmpeg");
    expect(status).toBe(0);
  });

  it("installs nothing when nobody answers, and says what is missing", () => {
    node("v22.18.0");
    fake("pnpm");
    brew();
    const { status, out, calls } = setup();
    expect(calls).toEqual([]);
    expect(out).toContain("必要なツールが足りません");
    expect(status).toBe(1);
  });

  it("stops at a Node that is too old, before anything of the repository is installed", () => {
    node("v22.17.1");
    for (const tool of ["pnpm", "uv", "ffmpeg"]) fake(tool);
    const { status, out, calls } = setup();
    expect(out).toContain("v22.17.1");
    expect(calls).toEqual([]);
    expect(status).toBe(1);
  });

  it("turns pnpm on through corepack", () => {
    node("v22.18.0");
    for (const tool of ["uv", "ffmpeg"]) fake(tool);
    fake(
      "corepack",
      `printf '#!/bin/sh\\necho "pnpm $*" >> "${bin}/calls"\\n' > "${bin}/pnpm"
/bin/chmod +x "${bin}/pnpm"`,
    );
    expect(setup()).toMatchObject({
      status: 0,
      calls: ["corepack enable", "pnpm bootstrap"],
    });
  });

  it("changes nothing with --check", () => {
    node("v22.18.0");
    fake("corepack");
    brew();
    const { status, calls } = setup("y\ny\n", "--check");
    expect(calls).toEqual([]);
    expect(status).toBe(1);
    expect(setup("", "--nope").status).toBe(2);
  });
});
