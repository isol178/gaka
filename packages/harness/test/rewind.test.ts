import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendRewind,
  formatProgressLine,
  formatVersionQuestion,
  type LargeChange,
  noteInbox,
  type PersonNote,
  type Progress,
  parseVersionAnswer,
  progressWriter,
  REPO_ROOT,
  renderRecap,
  runSession,
  ScriptedAdapter,
  type SessionConfig,
  type SessionEvent,
  type SessionRecord,
  startWatchServer,
  type VersionQuestion,
  type WatchServer,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const dirs: string[] = [];
const servers: WatchServer[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "gaka-rewind-"));
  dirs.push(d);
  return d;
}
/** A run directory that looks like a running run with this many finished versions. */
function running(finished: number, extra: Partial<Progress> = {}): string {
  const dir = tempDir();
  const progress = { phase: "painting", scores: Array(finished).fill(5), ...extra };
  writeFileSync(join(dir, "progress.json"), JSON.stringify(progress));
  return dir;
}
const at = "2026-01-01T00:00:00.000Z";

/** Version 2 comes out worse than version 1; version 3 rewrites only the water. */
async function run(extra: Partial<SessionConfig> = {}) {
  const c = cassette("landscape-rewind");
  const painter = new ScriptedAdapter(profile("scripted"), c.painter);
  const critic = new ScriptedAdapter(profile("scripted"), c.critic);
  const events: SessionEvent[] = [];
  const record = await runSession({
    brief: "A quiet mountain lake at dawn",
    canvas: CANVAS,
    painter,
    critic,
    maxIterations: 3,
    maxRetries: 0,
    observation: "B",
    imageTokenBudget: 10_000,
    compare: true,
    onEvent: (e) => events.push(e),
    ...extra,
  });
  return { record, painter, critic, events };
}
/** Hands the note over at the first read after `finished` versions exist. */
function noteAfter(finished: number, note: PersonNote) {
  let done = 0;
  let given = false;
  return {
    onEvent: (e: SessionEvent) => {
      if (e.type === "iteration") done = e.iteration.index;
    },
    notes: () => {
      if (given || done < finished) return [];
      given = true;
      return [note];
    },
  };
}
const layer = (r: SessionRecord, i: number, id: string) =>
  r.iterations[i]?.painting.layers.find((l) => l.id === id);

describe("going back to an earlier version", () => {
  it("paints, compares and shows the difference from the picked version", async () => {
    const questions: VersionQuestion[] = [];
    const { record, painter, critic, events } = await run({
      chooseVersion: async (q) => {
        questions.push(q);
        return 1;
      },
    });
    expect(questions).toEqual([
      {
        purpose: "revise",
        iteration: 2,
        base: 1,
        reasons: ["The dawn light is gone.", "The dawn light is gone."],
        versions: [
          { index: 1, score: 6 },
          { index: 2, score: 4 },
        ],
      },
    ]);
    expect(record.iterations.map((it) => [it.index, it.base, it.baseBy])).toEqual([
      [1, undefined, undefined],
      [2, undefined, undefined],
      [3, 1, "person"],
    ]);
    expect(layer(record, 2, "sky")).toEqual(layer(record, 0, "sky"));
    expect(layer(record, 2, "sky")).not.toEqual(layer(record, 1, "sky"));

    // The Painter gets version 1 and its fixes, not those of version 2.
    const prompt = painter.requests[2]?.prompt ?? "";
    expect(prompt).toContain("Calm the surface");
    expect(prompt).not.toContain("Bring the dawn light back");
    expect(prompt).toContain(JSON.stringify(record.iterations[0]?.painting));
    // The comparison after the third version shows version 1 again, not version 2.
    const shown = (n: number) => critic.requests[n]?.images?.[0]?.png;
    expect(shown(5)).toEqual(shown(2));

    const last = events.filter((e) => e.type === "iteration").at(-1);
    expect(last?.type === "iteration" && last.changed).toEqual(["water"]);
    const lines = events.map((e) => formatProgressLine(e, 3) ?? "").join("\n");
    expect(lines).toContain("反復 3/3: 反復 1 に戻して描き直します");
    expect(lines).toContain("反復 1 との比較: 良くなった");

    const md = renderRecap(record);
    expect(md).toContain("- 反復 3 は、反復 1 から描き直した（人が選択）");
    expect(md).toContain("- 反復 3（反復 1 と比較）: 良くなった");
    expect(md).toMatch(/\| 3 \| 8 \| water \|/);
    const dir = tempDir();
    events.forEach(progressWriter(dir));
    const p = JSON.parse(readFileSync(join(dir, "progress.json"), "utf8")) as Progress;
    expect(p.bases).toEqual([null, null, 1]);
  });

  it("follows a note instead of asking, and keeps earlier requests off the new line", async () => {
    const chooseVersion = vi.fn(async () => 2);
    const first = noteAfter(1, { text: "Make it night.", at });
    const second = noteAfter(2, { text: "Keep the sky.", base: 1, at });
    const { record, painter, critic } = await run({
      chooseVersion,
      onEvent: (e) => {
        first.onEvent(e);
        second.onEvent(e);
      },
      notes: () => [...first.notes(), ...second.notes()],
    });
    expect(chooseVersion).not.toHaveBeenCalled();
    expect(record.iterations[2]).toMatchObject({ base: 1, baseBy: "person" });
    expect(painter.requests[2]?.prompt).toContain("1. Keep the sky.");
    // "Make it night." led to version 2, which this version does not build on.
    expect(critic.requests[1]?.prompt).toContain("Make it night.");
    expect(critic.requests[4]?.prompt).toContain("Keep the sky.");
    expect(critic.requests[4]?.prompt).not.toContain("Make it night.");
  });

  it("asks about the fixes of the version that will be revised", async () => {
    // Version 2 wants fixes in two layers (large); version 1 only in one.
    const changes: LargeChange[] = [];
    const approve = async (change: LargeChange) => {
      changes.push(change);
      return true;
    };
    await run({ approve, chooseVersion: async () => 1 });
    expect(changes).toEqual([]);
    await run({ approve, chooseVersion: async () => undefined });
    expect(changes.map((c) => c.fixes.map((f) => f.layer))).toEqual([["sky", "water"]]);
  });

  it("asks again when a note picks another version during the question about fixes", async () => {
    const c = cassette("landscape-rewind");
    // Version 1 wants fixes in two layers here, so both versions need a yes.
    const fixes = ["sky", "water"].map((l) => ({ layer: l, instruction: `v1 ${l}` }));
    const replies = [{ text: JSON.stringify({ score: 6, done: false, fixes }) }];
    const critic = () =>
      new ScriptedAdapter(profile("scripted"), [...replies, ...c.critic.slice(1)]);
    const go = async (answer: (change: LargeChange) => boolean, pickAt: "approve" | "choose") => {
      let sent: PersonNote[] = [];
      const changes: LargeChange[] = [];
      const { record } = await run({
        critic: critic(),
        notes: () => sent.splice(0),
        chooseVersion: async () => {
          if (pickAt === "choose") sent = [{ base: 1, at }];
          return 2;
        },
        approve: async (change) => {
          changes.push(change);
          if (pickAt === "approve" && changes.length === 2) sent = [{ base: 1, at }];
          return answer(change);
        },
      });
      return { record, asked: changes.slice(1).map((ch) => ch.fixes[0]?.instruction) };
    };
    const during = await go(() => true, "approve");
    expect(during.asked).toEqual(["Bring the dawn light back.", "v1 sky"]);
    expect(during.record.iterations[2]?.base).toBe(1);
    // Only fixes that were carried out are recorded as approved.
    expect(during.record.decisions?.map((d) => d.fixes[0]?.instruction)).toEqual([
      "v1 sky",
      "v1 sky",
    ]);
    const chosen = await go(() => true, "choose");
    expect(chosen.asked).toEqual(["v1 sky"]);
    const no = await go((ch) => ch.fixes[0]?.instruction === "v1 sky", "approve");
    expect(no.record.status).toBe("declined");
    expect(no.asked).toHaveLength(1);
  });

  it("uses a version picked in a note while the question was open", async () => {
    let sent: PersonNote[] = [];
    const { record } = await run({
      notes: () => sent.splice(0),
      chooseVersion: async () => {
        sent = [{ base: 1, at }];
        return 2;
      },
    });
    expect(record.iterations[2]?.base).toBe(1);
  });

  it("ignores a version that does not exist", async () => {
    const late = noteAfter(2, { base: 7, at });
    const lines: (string | undefined)[] = [];
    const { record } = await run({
      notes: late.notes,
      onEvent: (e) => {
        late.onEvent(e);
        lines.push(formatProgressLine(e, 3));
      },
    });
    expect(record.iterations[2]).not.toHaveProperty("base");
    expect(layer(record, 2, "sky")).toEqual(layer(record, 1, "sky"));
    expect(lines).toContain("反復 3/3: 反復 7 はないので、その指定は使いません");
  });

  it("can go back to the starting point of a branch, with its note", async () => {
    const c = cassette("landscape-rewind");
    const painting = JSON.parse(c.painter[0]?.text ?? "");
    const painter = new ScriptedAdapter(profile("scripted"), c.painter.slice(1));
    const record = await runSession({
      brief: "b",
      canvas: CANVAS,
      from: { painting, note: "More mist." },
      painter,
      critic: new ScriptedAdapter(profile("scripted"), c.critic.slice(1)),
      maxIterations: 2,
      maxRetries: 0,
      observation: "B",
      imageTokenBudget: 10_000,
      compare: true,
      chooseVersion: async (q) => q.base,
    });
    expect(record.iterations.map((it) => it.base)).toEqual([undefined, 0]);
    expect(painter.requests[1]?.prompt).toContain("1. More mist.");
    expect(layer(record, 1, "sky")).toEqual(painting.layers[0]);
    expect(renderRecap(record)).toContain("- 反復 2 は、出発点から描き直した");
  });
});

describe("without a person", () => {
  it("goes on from the newest version and says in the recap that the last one was worse", async () => {
    const { record } = await run({ maxIterations: 2 });
    expect(record).not.toHaveProperty("finalIteration");
    expect(record.finalPainting).toEqual(record.iterations[1]?.painting);
    expect(renderRecap(record)).toContain("最後の版は、反復 1 より悪くなった");
    const full = await run();
    expect(full.record.iterations.every((it) => it.base === undefined)).toBe(true);
    expect(layer(full.record, 2, "sky")).toEqual(layer(full.record, 1, "sky"));
  });
});

describe("the finished version", () => {
  it("is the one a person picks when the last one came out worse", async () => {
    const outDir = tempDir();
    let savedFirst = false;
    const { record, events } = await run({
      maxIterations: 2,
      outDir,
      chooseVersion: async (q) => {
        expect(q.purpose).toBe("final");
        savedFirst = readFileSync(join(outDir, "session.json"), "utf8").includes("finalScore");
        return 1;
      },
    });
    expect(savedFirst).toBe(true);
    expect(record).toMatchObject({ finalIteration: 1, finalScore: 6, status: "max_iterations" });
    expect(record.finalPainting).toEqual(record.iterations[0]?.painting);
    const saved = JSON.parse(readFileSync(join(outDir, "session.json"), "utf8")) as SessionRecord;
    expect(saved.finalIteration).toBe(1);
    expect(renderRecap(record)).toContain("- 完成とした版: 反復 1（人が選択）");
    const end = events.at(-1);
    expect(end && formatProgressLine(end, 2)).toContain("完成とした版: 反復 1");
  });

  it("stays the last one without an answer, even when asking fails", async () => {
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const none = await run({ maxIterations: 2, chooseVersion: async () => undefined });
    const failed = await run({
      maxIterations: 2,
      chooseVersion: async () => {
        throw new Error("terminal closed");
      },
    });
    expect(warn).toHaveBeenCalledOnce();
    for (const { record } of [none, failed]) {
      expect(record.status).toBe("max_iterations");
      expect(record).not.toHaveProperty("finalIteration");
      expect(record.finalScore).toBe(4);
    }
  });
});

describe("the question on the terminal", () => {
  const q: VersionQuestion = {
    purpose: "revise",
    iteration: 3,
    base: 2,
    reasons: ["too dark"],
    versions: [
      { index: 0 },
      { index: 1, score: 5 },
      { index: 2, score: 6 },
      { index: 3, score: 4 },
    ],
  };
  it("lists the versions and reads the answer", () => {
    const text = formatVersionQuestion(q);
    expect(text).toContain("反復 3 は、反復 2 より悪くなった");
    expect(text).toContain("  0: 出発点\n  1: 反復 1（5 点）");
    expect(parseVersionAnswer("", q)).toBe(3);
    expect(parseVersionAnswer(" B ", q)).toBe(2);
    expect(parseVersionAnswer("0", q)).toBe(0);
    expect(parseVersionAnswer("p", q)).toBeUndefined();
    const withPlanner = { ...q, planner: true };
    expect(formatVersionQuestion(withPlanner)).toContain("p で Planner に任せる");
    expect(parseVersionAnswer("p", withPlanner)).toBe("planner");
    for (const bad of ["9", "-1", "1.5", "はい"])
      expect(parseVersionAnswer(bad, q)).toBeUndefined();
  });
});

describe("asking a running run to go back", () => {
  it("writes the version, with or without an instruction", () => {
    const dir = running(2);
    appendRewind(dir, 1);
    appendRewind(dir, 2, " Darker sky ");
    expect(noteInbox(dir)()).toMatchObject([{ base: 1 }, { base: 2, text: "Darker sky" }]);
  });

  it("refuses versions that do not exist", () => {
    const dir = running(2);
    for (const bad of [0, 3, -1, 1.5, "1"]) expect(() => appendRewind(dir, bad)).toThrow();
    expect(() => appendRewind(dir, 3)).toThrow("反復 3 はありません（選べる版: 反復 1、反復 2）");
    expect(noteInbox(dir)()).toEqual([]);
    const branch = running(0, { parent: { run: "runs/x", iteration: 2 } });
    expect(appendRewind(branch, 0).base).toBe(0);
  });

  it("is refused once no revision can follow", async () => {
    const last = running(2, { iteration: 3, maxIterations: 3 });
    expect(() => appendRewind(last, 1)).toThrow("これ以上描き直しません");
    expect(appendRewind(running(2, { iteration: 2, maxIterations: 3 }), 1).base).toBe(1);

    // While the finished version is being asked about, progress.json says so.
    const dir = tempDir();
    let phase = "";
    await run({
      maxIterations: 2,
      onEvent: progressWriter(dir),
      chooseVersion: async () => {
        phase = JSON.parse(readFileSync(join(dir, "progress.json"), "utf8")).phase;
        expect(() => appendRewind(dir, 1)).toThrow("これ以上描き直しません");
        return 1;
      },
    });
    expect(phase).toBe("choosing_final");
  });

  it("works through gaka note --base", () => {
    const dir = running(2);
    const cli = (...args: string[]) =>
      spawnSync(
        join(REPO_ROOT, "node_modules/.bin/tsx"),
        [join(REPO_ROOT, "packages/harness/src/cli.ts"), "note", ...args],
        { encoding: "utf8" },
      );
    expect(cli(dir, "--base", "1").status).toBe(0);
    expect(cli(dir, "Darker sky", "--base", "2").status).toBe(0);
    for (const typo of [`${dir}-typo`, "runs/typo", "2026-12-25T10-44-41-649Z"]) {
      const r = cli(typo, "--base", "1");
      expect(r.status, typo).toBe(2);
      expect(r.stderr).toContain("というフォルダはありません");
    }
    const missing = cli(dir, "--base", "5");
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain("反復 5 はありません");
    expect(noteInbox(dir)()).toMatchObject([{ base: 1 }, { base: 2, text: "Darker sky" }]);
  });

  it("works through the pages", async () => {
    const dir = running(2, { runId: "this-run" });
    const s = await startWatchServer({
      runsDir: dirname(dir),
      port: 0,
      cacheDir: tempDir(),
    });
    servers.push(s);
    const post = (body: unknown) =>
      fetch(new URL(`/api/runs/${basename(dir)}/notes`, s.url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post({ base: 1, run: "this-run" })).status).toBe(201);
    const bad = await post({ base: 9, run: "this-run" });
    expect(bad.status).toBe(400);
    // A button left over from another run must not rewind this one.
    expect((await post({ base: 1, run: "earlier-run" })).status).toBe(409);
    expect((await post({ base: 1 })).status).toBe(409);
    expect(await bad.json()).toMatchObject({ error: expect.stringContaining("反復 9 は") });
    expect(noteInbox(dir)()).toMatchObject([{ base: 1 }]);
  });
});
