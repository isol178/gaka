import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAdapter,
  MailboxAdapter,
  openMailbox,
  readRun,
  renderRecap,
  runSession,
} from "../src/index.ts";
import { usageOf } from "../src/serve/app/model.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "gaka-mailbox-"));
  dirs.push(d);
  return d;
};
const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const p = profile("claude-haiku-5-5-workflow");

describe("MailboxAdapter", () => {
  it("writes the request, and takes the reply only once it is marked done", async () => {
    const dir = tempDir();
    const png = Buffer.from(PNG_1X1, "base64");
    const reply = new MailboxAdapter(p, { dir, role: "critic", pollMs: 5 }).complete({
      system: "S",
      prompt: "P",
      images: [{ label: "thumbnail", png }],
    });
    const at = join(dir, "001");
    expect(readdirSync(dir)).toEqual(["001"]);
    expect(readFileSync(join(at, "system.md"), "utf8")).toBe("S");
    expect(readFileSync(join(at, "prompt.md"), "utf8")).toBe("P");
    expect(readFileSync(join(at, "image-1.png"))).toEqual(png);
    expect(JSON.parse(readFileSync(join(at, "request.json"), "utf8"))).toEqual({
      role: "critic",
      model: "claude-haiku-5-5",
      images: [{ file: "image-1.png", label: "thumbnail" }],
    });
    let settled = false;
    reply.then(() => {
      settled = true;
    });
    writeFileSync(join(at, "reply.txt"), "{");
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    writeFileSync(join(at, "reply.txt"), "{}");
    writeFileSync(join(at, "done"), "");
    expect(await reply).toMatchObject({ text: "{}", usage: { inputTokens: 0, outputTokens: 0 } });
  });

  it("gives up when no reply comes, and refuses a folder that was used", async () => {
    const dir = tempDir();
    const a = new MailboxAdapter(p, { dir, role: "painter", pollMs: 5, timeoutMs: 10 });
    await expect(a.complete({ system: "", prompt: "" })).rejects.toThrow(/no reply/);
    expect(() => openMailbox(dir)).toThrow(/--out/);
    expect(() => createAdapter(p)).toThrow(/gaka paint/);
  });

  it("runs a whole session, whose usage and cost are kept as unknown", async () => {
    const runs = tempDir();
    const outDir = join(runs, "run");
    const dir = join(outDir, "mailbox");
    mkdirSync(outDir);
    openMailbox(dir);
    const c = cassette("landscape-planned");
    const left = {
      planner: [...(c.planner ?? [])],
      painter: [...c.painter],
      critic: [...c.critic],
    };
    // Stands in for the workflow: answers each request as it appears.
    let n = 1;
    const answering = setInterval(() => {
      const at = join(dir, String(n).padStart(3, "0"));
      if (!existsSync(at)) return;
      const { role } = JSON.parse(readFileSync(join(at, "request.json"), "utf8"));
      const turn = left[role as keyof typeof left].shift();
      writeFileSync(join(at, "reply.txt"), turn?.text ?? "");
      writeFileSync(join(at, "done"), "");
      n++;
    }, 5);
    const adapter = (role: string) => createAdapter(p, {}, { dir, role, pollMs: 5 });
    try {
      const record = await runSession({
        brief: "A quiet mountain lake at dawn",
        canvas: CANVAS,
        planner: adapter("planner"),
        painter: adapter("painter"),
        critic: adapter("critic"),
        maxIterations: 3,
        maxRetries: 2,
        observation: "B",
        imageTokenBudget: 4000,
        outDir,
      });
      expect(record.finalPainting).toBeDefined();
      expect(record.models?.painter.unmetered).toBe(true);
      expect(renderRecap(record)).toContain("費用: 記録なし");
      expect(renderRecap(record)).not.toContain("$0");
      const detail = readRun(runs, "run");
      if (detail === undefined) throw new Error("no run");
      expect(detail.summary.spentUsd).toBeNull();
      for (const u of usageOf(detail)) {
        expect(u).toMatchObject({ inputTokens: null, outputTokens: null, costUsd: null });
      }
    } finally {
      clearInterval(answering);
    }
  });
});
