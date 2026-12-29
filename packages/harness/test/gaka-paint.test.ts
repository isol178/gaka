import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REPO_ROOT } from "../src/paths.ts";

// The workflow runs inside Claude Code. Here stand-ins play its subagents, but the shell commands
// in the prompts are run for real, since they decide which request is answered next.
const SOURCE = readFileSync(join(REPO_ROOT, ".claude/workflows/gaka-paint.js"), "utf8").replace(
  "export const meta",
  "const meta",
);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const mailbox = () => {
  const d = mkdtempSync(join(tmpdir(), "gaka workflow-"));
  dirs.push(d);
  return d;
};
const ask = (dir: string, id: string, model = "claude-haiku-5-5") => {
  mkdirSync(join(dir, id));
  writeFileSync(join(dir, id, "request.json"), JSON.stringify({ role: "painter", model }, null, 2));
};
const close = (dir: string) => writeFileSync(join(dir, "closed"), "");

type Found = { state: string; id?: string; model?: string };

/** Runs the command of a prompt, with its wait cut to one look. */
function look(prompt: string): Found {
  const command = prompt.slice(prompt.indexOf("out=waiting")).replace(/seq \d+/, "seq 1");
  const [first = "", ...rest] = execFileSync("bash", ["-c", command], { encoding: "utf8" })
    .trim()
    .split("\n");
  if (first === "closed" || first === "waiting") return { state: first };
  return { state: "request", id: first, model: JSON.parse(rest.join("\n")).model };
}

async function run(
  dir: string,
  on: { answer?: (id: string) => void; wait?: (count: number) => void } = {},
  args: Record<string, unknown> = {},
) {
  const answered: string[] = [];
  const logs: string[] = [];
  let waits = 0;
  const agent = async (prompt: string, opts: { label: string; model: string }) => {
    const id = /^request (\d+)/.exec(opts.label)?.[1];
    if (id === undefined) {
      waits += 1;
      on.wait?.(waits);
    } else {
      answered.push(`${id} ${opts.model}`);
      if (on.answer) on.answer(id);
      else writeFileSync(join(dir, id, "done"), "");
    }
    return look(prompt);
  };
  const body = new Function(
    "args",
    "agent",
    "phase",
    "log",
    `return (async () => {${SOURCE}\n})()`,
  );
  await body(
    { mailbox: dir, ...args },
    agent,
    () => {},
    (line: string) => logs.push(line),
  );
  return { answered, logs, waits };
}

describe("the gaka-paint workflow", () => {
  it("keeps waiting while a person decides, then answers the next request", async () => {
    const dir = mailbox();
    ask(dir, "001");
    const result = await run(dir, {
      answer: (id) => {
        writeFileSync(join(dir, id, "done"), "");
        if (id === "002") close(dir);
      },
      wait: (count) => {
        if (count === 4) ask(dir, "002", "claude-opus-5-6");
      },
    });
    expect(result.answered).toEqual(["001 claude-haiku-5-5", "002 claude-opus-5-6"]);
    expect(result.waits).toBe(4);
  });

  it("skips answered requests when run again, past 008 as well", async () => {
    const dir = mailbox();
    for (let n = 1; n <= 9; n++) {
      const id = `00${n}`;
      ask(dir, id);
      if (n < 9) writeFileSync(join(dir, id, "done"), "");
    }
    const { answered } = await run(dir, {
      answer: (id) => {
        writeFileSync(join(dir, id, "done"), "");
        close(dir);
      },
    });
    expect(answered).toEqual(["009 claude-haiku-5-5"]);
  });

  it("answers nothing once the run is over, even with a request left", async () => {
    const dir = mailbox();
    ask(dir, "001");
    close(dir);
    expect((await run(dir)).answered).toEqual([]);
    expect(existsSync(join(dir, "001", "done"))).toBe(false);
  });

  it("gives up a wait that never ends, and says how to go on", async () => {
    const { waits, logs } = await run(mailbox(), {}, { maxWaits: 2 });
    expect(waits).toBe(2);
    expect(logs.join()).toContain("再開");
  });

  it("stops instead of asking again when a reply was not marked done", async () => {
    const dir = mailbox();
    ask(dir, "001");
    await expect(run(dir, { answer: () => {} })).rejects.toThrow(/001/);
  });
});
