import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendNote,
  formatProgressLine,
  MAX_NOTE_CHARS,
  NOTES_FILE,
  noteInbox,
  type PersonNote,
  progressWriter,
  REPO_ROOT,
  renderRecap,
  runSession,
  ScriptedAdapter,
  type SessionEvent,
  startWatchServer,
  type WatchServer,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const dirs: string[] = [];
const servers: WatchServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "gaka-notes-"));
  dirs.push(d);
  return d;
}
function running(dir: string, phase = "painting"): string {
  writeFileSync(join(dir, "progress.json"), JSON.stringify({ phase }));
  return dir;
}

describe("the notes inbox", () => {
  it("gives each note once, in order, and only whole lines", () => {
    const dir = tempDir();
    const read = noteInbox(dir);
    expect(read()).toEqual([]);
    appendNote(dir, "  Darker sky  ", new Date("2026-12-13T06:00:00Z"));
    expect(read()).toEqual([{ text: "Darker sky", at: "2026-12-13T06:00:00.000Z" }]);
    expect(read()).toEqual([]);
    appendFileSync(join(dir, NOTES_FILE), "not json\n");
    appendNote(dir, "Lower ridge");
    appendFileSync(join(dir, NOTES_FILE), '{"text":"half');
    expect(read().map((n) => n.text)).toEqual(["Lower ridge"]);
    appendFileSync(join(dir, NOTES_FILE), ` a note","at":"x"}\n`);
    expect(read().map((n) => n.text)).toEqual(["half a note"]);
  });

  it("refuses an empty or overlong note", () => {
    const dir = tempDir();
    expect(() => appendNote(dir, "   ")).toThrow(/empty/);
    expect(() => appendNote(dir, "x".repeat(MAX_NOTE_CHARS + 1))).toThrow(/at most/);
    expect(() => appendNote(dir, 3)).toThrow(/text/);
  });
});

describe("notes in a session", () => {
  const c = cassette("landscape-planned");
  const note: PersonNote = { text: "Make the sky darker", at: "2026-12-13T06:00:00.000Z" };

  it("go to the next revision before the Critic's fixes and are kept in the record", async () => {
    let calls = 0;
    const events: SessionEvent[] = [];
    const painter = new ScriptedAdapter(profile("scripted"), c.painter);
    const record = await runSession({
      brief: "A quiet mountain lake at dawn",
      canvas: CANVAS,
      planner: new ScriptedAdapter(profile("scripted"), c.planner ?? []),
      painter,
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      maxIterations: 4,
      maxRetries: 2,
      observation: "B",
      imageTokenBudget: 10_000,
      notes: () => (++calls === 1 ? [note] : []),
      onEvent: (e) => events.push(e),
    });
    // Read once, before the only revision; never before the first painting.
    expect(calls).toBe(1);
    expect(record.status).toBe("done");
    expect(record.iterations[0]).not.toHaveProperty("notes");
    expect(record.iterations[1]?.notes).toEqual([note]);
    const prompt = painter.requests.at(-1)?.prompt ?? "";
    expect(prompt).toContain(
      "The person asks for this change (they come first):\n1. Make the sky darker",
    );
    expect(prompt).toContain("Critic's requested fixes (use them only where they agree");
    expect(prompt.indexOf("Make the sky darker")).toBeLessThan(prompt.indexOf("Critic's"));

    const noted = events.find((e) => e.type === "notes");
    expect(noted && formatProgressLine(noted, 4)).toBe(
      "反復 2/4: 指示を受けました: Make the sky darker",
    );
    const md = renderRecap(record);
    expect(md).toContain("## 途中で追加した指示\n\n- 反復 2: Make the sky darker");

    const dir = tempDir();
    const write = progressWriter(dir);
    for (const e of events) write(e);
    const progress = JSON.parse(readFileSync(join(dir, "progress.json"), "utf8"));
    expect(progress.notesUsed).toEqual([{ iteration: 2, ...note }]);
  });
});

describe("POST /notes on the watch page", () => {
  async function serve(runDir: string) {
    const s = await startWatchServer({ runDir, runsDir: runDir, port: 0, cacheDir: tempDir() });
    servers.push(s);
    return s;
  }
  const post = (url: string, body: string, headers: Record<string, string> = {}) =>
    fetch(new URL("notes", url), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });

  it("adds the note to the running run's inbox", async () => {
    const dir = running(tempDir());
    const s = await serve(dir);
    const res = await post(s.url, JSON.stringify({ text: "Darker sky" }), {
      origin: s.url.replace(/\/$/, ""),
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as PersonNote).text).toBe("Darker sky");
    expect(noteInbox(dir)().map((n) => n.text)).toEqual(["Darker sky"]);
  });

  it("refuses posts from other sites, non-JSON bodies, bad notes and finished runs", async () => {
    const dir = running(tempDir());
    const s = await serve(dir);
    expect((await post(s.url, "{}", { origin: "https://evil.example" })).status).toBe(403);
    const form = await fetch(new URL("notes", s.url), {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ text: "x" }),
    });
    expect(form.status).toBe(403);
    expect((await post(s.url, JSON.stringify({ text: " " }))).status).toBe(400);
    expect((await post(s.url, "not json")).status).toBe(400);
    running(dir, "done");
    expect((await post(s.url, JSON.stringify({ text: "late" }))).status).toBe(409);
    expect(noteInbox(dir)()).toEqual([]);
  });

  it("puts a note box on the page", async () => {
    const s = await serve(running(tempDir()));
    const html = await (await fetch(s.url)).text();
    expect(html).toContain('id="note-form"');
  });
});

describe("gaka note", () => {
  const cli = (...args: string[]) =>
    spawnSync(
      join(REPO_ROOT, "node_modules/.bin/tsx"),
      [join(REPO_ROOT, "packages/harness/src/cli.ts"), "note", ...args],
      { encoding: "utf8" },
    );

  it("writes to a running run and refuses one that has ended", () => {
    const dir = running(tempDir());
    expect(cli(dir, "Lower the ridge").status).toBe(0);
    expect(noteInbox(dir)().map((n) => n.text)).toEqual(["Lower the ridge"]);
    running(dir, "done");
    const r = cli(dir, "late");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("実行中ではない");
  });
});
