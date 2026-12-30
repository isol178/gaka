import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  agreement,
  appendFeedback,
  appendUiFeedback,
  currentFeedback,
  FEEDBACK_FILE,
  FeedbackError,
  type IterationRecord,
  type PreferenceEntry,
  parseFeedback,
  readFeedback,
  startWatchServer,
  UI_FEEDBACK_FILE,
  type WatchServer,
} from "../src/index.ts";
import { agreementLine, nextPair } from "../src/serve/app/model.ts";

const dirs: string[] = [];
const servers: WatchServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "gaka-feedback-"));
  dirs.push(d);
  return d;
};

describe("feedback entries", () => {
  it("takes a rating of the run or a version, a preference and a withdrawal, and nothing else", () => {
    const v = [1, 2, 3];
    expect(parseFeedback({ kind: "rating", rating: "good" }, v)).toEqual({
      kind: "rating",
      version: null,
      rating: "good",
    });
    expect(
      parseFeedback({ kind: "rating", version: 2, rating: "bad", note: " 空が重い " }, v),
    ).toEqual({ kind: "rating", version: 2, rating: "bad", note: "空が重い" });
    expect(parseFeedback({ kind: "preference", versions: [1, 3], picked: null }, v)).toMatchObject({
      versions: [1, 3],
      picked: null,
    });
    const bad = [
      { kind: "rating", rating: "ok" },
      { kind: "rating", version: 9, rating: "good" },
      { kind: "rating", rating: "good", note: "x".repeat(1001) },
      { kind: "preference", versions: [1, 1], picked: 1 },
      { kind: "preference", versions: [1, 2], picked: 3 },
      { kind: "preference", versions: [1], picked: 1 },
      { kind: "withdraw" },
      { kind: "score", value: 9 },
      null,
    ];
    for (const b of bad) expect(() => parseFeedback(b, v)).toThrow(FeedbackError);
  });

  it("adds lines, lets a later one correct or take back an earlier one, and skips broken lines", () => {
    const dir = tempDir();
    const v = [1, 2];
    const t = (n: number) => new Date(Date.UTC(2026, 11, 29, 0, n));
    const first = appendFeedback(dir, { kind: "rating", version: 1, rating: "good" }, v, t(1));
    appendFeedback(dir, { kind: "rating", version: 1, rating: "bad", note: "見直した" }, v, t(2));
    const run = appendFeedback(dir, { kind: "rating", rating: "good" }, v, t(3));
    appendFeedback(dir, { kind: "preference", versions: [1, 2], picked: 2 }, v, t(4));
    appendFeedback(dir, { kind: "preference", versions: [2, 1], picked: 1 }, v, t(5));
    appendFeedback(dir, { kind: "withdraw", target: run.id }, v, t(6));
    appendFileSync(join(dir, FEEDBACK_FILE), '{"half": \n{"kind":"rating"}\n');
    const { entries, skipped } = readFeedback(dir);
    expect(skipped).toBe(2);
    expect(entries).toHaveLength(6);
    // The file is only ever added to: the first rating is still there.
    expect(readFileSync(join(dir, FEEDBACK_FILE), "utf8")).toContain(first.id);
    const { ratings, preferences } = currentFeedback(entries);
    expect(ratings).toEqual([
      expect.objectContaining({ version: 1, rating: "bad", note: "見直した" }),
    ]);
    expect(preferences).toEqual([expect.objectContaining({ versions: [2, 1], picked: 1 })]);
    expect(readFeedback(join(dir, "missing"))).toEqual({ entries: [], skipped: 0 });
  });

  it("leaves nothing when the newest entry for a thing was taken back", () => {
    const dir = tempDir();
    const v = [1, 2];
    appendFeedback(dir, { kind: "rating", version: 1, rating: "good" }, v);
    const bad = appendFeedback(dir, { kind: "rating", version: 1, rating: "bad" }, v);
    appendFeedback(dir, { kind: "preference", versions: [1, 2], picked: 1 }, v);
    const pick = appendFeedback(dir, { kind: "preference", versions: [1, 2], picked: 2 }, v);
    appendFeedback(dir, { kind: "withdraw", target: bad.id }, v);
    appendFeedback(dir, { kind: "withdraw", target: pick.id }, v);
    expect(currentFeedback(readFeedback(dir).entries)).toEqual({ ratings: [], preferences: [] });
  });

  it("reads only the entries about the run now in a folder painted in again", () => {
    const dir = tempDir();
    const v = [1, 2];
    appendFeedback(dir, { kind: "rating", rating: "good" }, v, new Date(), "earlier");
    appendFeedback(dir, { kind: "rating", rating: "bad" }, v, new Date(), "now");
    const ratings = readFeedback(dir, "now").entries.map((e) => (e as { rating: string }).rating);
    expect(ratings).toEqual(["bad"]);
    expect(readFeedback(dir, "earlier").entries).toHaveLength(1);
    expect(readFeedback(dir).entries).toEqual([]);
  });

  it("keeps what a person thinks of the pages apart from the runs", () => {
    const runs = tempDir();
    appendUiFeedback(runs, { note: "履歴の絞り込みが便利", page: "#/" });
    expect(readFileSync(join(runs, UI_FEEDBACK_FILE), "utf8")).toContain("履歴の絞り込みが便利");
    expect(() => appendUiFeedback(runs, { note: "  " })).toThrow(FeedbackError);
  });
});

describe("agreement with the Critic", () => {
  const it2 = (index: number, verdict?: "better" | "worse" | "tie", base?: number) =>
    ({
      index,
      ...(base !== undefined ? { base } : {}),
      critique: { score: 5 },
      ...(verdict !== undefined ? { comparison: { verdict, votes: [] } } : {}),
    }) as unknown as IterationRecord;
  const pref = (versions: [number, number], picked: number | null) =>
    ({ kind: "preference", id: "x", at: "", versions, picked }) as PreferenceEntry;

  it("counts only pairs the Critic compared, where both chose", () => {
    const its = [it2(1), it2(2, "better"), it2(3, "worse"), it2(4, "tie"), it2(5, "better", 2)];
    const a = agreement(
      [
        pref([1, 2], 2), // the Critic too
        pref([3, 2], 3), // the Critic kept 2
        pref([3, 4], 4), // a tie: not counted
        pref([1, 3], 1), // never compared
        pref([2, 5], null), // no choice
        pref([5, 2], 5), // painted from 2, and better
      ],
      its,
    );
    expect(a).toEqual({ agree: 2, total: 3 });
    expect(agreementLine(a)).toBe("人の好みと Critic の比較が一致: 3 組のうち 2 組（67%）");
    expect(agreementLine({ agree: 0, total: 0 })).toContain("まだありません");
  });

  it("offers the pairs the Critic compared first, then the others, each once", () => {
    const its = [it2(1), it2(2, "better"), it2(3, "worse")];
    const left = () => true;
    expect(nextPair(its, [], left)).toEqual({
      left: 2,
      right: 3,
      critic: { picked: 2, verdict: "悪くなった" },
    });
    const right = () => false;
    expect(nextPair(its, [pref([2, 3], 2)], right)).toMatchObject({ left: 2, right: 1 });
    expect(nextPair(its, [pref([2, 3], 2), pref([1, 2], 2)], left)).toEqual({ left: 1, right: 3 });
    expect(
      nextPair(its, [pref([2, 3], 2), pref([1, 2], 2), pref([1, 3], null)], left),
    ).toBeUndefined();
  });

  it("says what the Critic made of a pair it called even, instead of saying it did not compare", () => {
    expect(nextPair([it2(1), it2(2, "tie")], [], () => true)).toEqual({
      left: 1,
      right: 2,
      critic: { picked: null, verdict: "引き分け" },
    });
  });
});

describe("feedback in gaka serve", () => {
  const session = (iterations: unknown[]) => ({
    brief: "Lake",
    status: "max_iterations",
    iterations,
    usage: {},
  });

  async function serve() {
    const runs = tempDir();
    for (const name of ["done", "going"]) mkdirSync(join(runs, name));
    const its = [1, 2].map((index) => ({
      index,
      critique: { score: 5 },
      ...(index === 2 ? { comparison: { verdict: "better", votes: [] } } : {}),
    }));
    for (const it of its) {
      writeFileSync(join(runs, "done", `iter-0${it.index}.json`), JSON.stringify(it));
      writeFileSync(join(runs, "going", `iter-0${it.index}.json`), JSON.stringify(it));
    }
    writeFileSync(join(runs, "done", "session.json"), JSON.stringify(session(its)));
    writeFileSync(
      join(runs, "going", "progress.json"),
      JSON.stringify({ phase: "painting", scores: [5, 5], pid: process.pid }),
    );
    const s = await startWatchServer({ runsDir: runs, port: 0, cacheDir: tempDir() });
    servers.push(s);
    const post = (path: string, body: unknown, origin?: string) =>
      fetch(new URL(path, s.url), {
        method: "POST",
        headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
        body: JSON.stringify(body),
      });
    return { runs, s, post };
  }

  it("takes feedback only for a finished run, and reports agreement over all runs", async () => {
    const { runs, s, post } = await serve();
    expect((await post("/api/runs/done/feedback", { kind: "rating", rating: "good" })).status).toBe(
      201,
    );
    const pref = { kind: "preference", versions: [1, 2], picked: 2 };
    expect((await post("/api/runs/done/feedback", pref)).status).toBe(201);
    expect((await post("/api/runs/going/feedback", pref)).status).toBe(409);
    expect((await post("/api/runs/missing/feedback", pref)).status).toBe(404);
    const wrong = await post("/api/runs/done/feedback", { kind: "rating", rating: "ok" });
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { error: string }).error).toContain("good か bad");
    expect((await post("/api/runs/done/feedback", pref, "https://evil.example")).status).toBe(403);

    const f = await (await fetch(new URL("/api/runs/done/feedback", s.url))).json();
    expect(f).toMatchObject({ skipped: 0, agreement: { agree: 1, total: 1 }, versions: [1, 2] });
    expect(f.ratings).toHaveLength(1);
    const summary = await (await fetch(new URL("/api/feedback", s.url))).json();
    expect(summary).toEqual({ ratings: 1, preferences: 1, agreement: { agree: 1, total: 1 } });

    expect((await post("/api/ui-feedback", { note: "見やすい" })).status).toBe(201);
    expect(readFileSync(join(runs, UI_FEEDBACK_FILE), "utf8")).toContain("見やすい");
    // Nothing of it is in what a running session reads.
    expect(readFileSync(join(runs, "going", "progress.json"), "utf8")).not.toContain("feedback");
  });

  it("counts agreement for a run stopped part way, from its iteration files", async () => {
    const { runs, s, post } = await serve();
    // The process is gone: the run counts as stopped and its record is not read.
    writeFileSync(
      join(runs, "going", "progress.json"),
      JSON.stringify({ runId: "r2", phase: "painting", scores: [5, 5], pid: 2 ** 30 }),
    );
    const pref = { kind: "preference", versions: [1, 2], picked: 2 };
    expect((await post("/api/runs/going/feedback", pref)).status).toBe(201);
    const f = await (await fetch(new URL("/api/runs/going/feedback", s.url))).json();
    expect(f.agreement).toEqual({ agree: 1, total: 1 });
    // Painted in again: a new run in the folder does not see that preference.
    writeFileSync(
      join(runs, "going", "progress.json"),
      JSON.stringify({ runId: "r3", phase: "done", scores: [5, 5] }),
    );
    const again = await (await fetch(new URL("/api/runs/going/feedback", s.url))).json();
    expect(again.preferences).toEqual([]);
  });
});
