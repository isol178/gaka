// Runs started from the pages (docs/plans/web-ui.md, P3). Each paints in a child process (D2), one
// at a time (D5), with a spending limit unless every role is a Claude Code workflow (D8). The page's
// answers reach the child only for the question it is asking now, in the run it belongs to.
import { type ChildProcess, fork } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { closeMailbox } from "../model/mailbox.ts";
import { createAdapter, loadProfiles } from "../model/profiles.ts";
import type { ObservationCondition } from "../observe.ts";
import { MODEL_PROFILES_DIR, REPO_ROOT } from "../paths.ts";
import { type PaintOptions, preparePaint } from "../run.ts";
import { isUnmetered } from "../usage.ts";
import type { FromChild, PaintAnswer, PaintQuestion, ToChild } from "./paint-protocol.ts";
import { findRun } from "./runs.ts";

const CHILD = fileURLToPath(new URL("./paint-child.ts", import.meta.url));

/** A request the pages may not make now, with the reason for the person. */
export class PaintRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** What the pages see of the run they started. */
export interface ActivePaint {
  /** The run folder's name under runs/. */
  run: string;
  startedAt: string;
  /** The question waiting for the person, with its number. */
  question?: { id: number } & PaintQuestion;
  /** Lines for the person, such as the command a Claude Code workflow waits for. */
  log: string[];
  /** Set once a stop was asked for. */
  stopping?: "break" | "now";
  /** Set once the child has ended. */
  ended?: { status: string; error?: string; costUsd?: number };
}

const CONDITIONS: readonly ObservationCondition[] = ["A", "B", "C"];

/** A model the start screen offers for a role. */
export interface ProfileChoice {
  id: string;
  model: string;
  vision: boolean;
  /** USD per million tokens; null for a workflow, whose spend is not known. */
  pricing: { inputPerMTok: number; outputPerMTok: number } | null;
  /** Answered by a Claude Code workflow: no API key, and no spending limit to set. */
  workflow: boolean;
  /** Why the model cannot be used now: the name of the environment variable that is not set. */
  missing?: string;
}

/** What the start screen offers. Keys are only said to be there or not, never sent (D11). */
export interface PaintSetupInfo {
  profiles: ProfileChoice[];
  defaults: {
    iterations: number;
    width: number;
    height: number;
    seed: number;
    condition: ObservationCondition;
  };
}

export function paintSetupInfo(env: NodeJS.ProcessEnv = process.env): PaintSetupInfo {
  const profiles: ProfileChoice[] = [];
  for (const p of loadProfiles(MODEL_PROFILES_DIR).values()) {
    // Scripted profiles only replay cassettes in tests.
    if (p.adapter === "scripted") continue;
    let missing: string | undefined;
    try {
      createAdapter(p, env, { dir: "", role: "painter" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      missing = /needs env (\S+)/.exec(message)?.[1] ?? message;
    }
    const workflow = isUnmetered(p);
    profiles.push({
      id: p.id,
      model: p.model,
      vision: p.vision,
      pricing: workflow ? null : p.pricing,
      workflow,
      ...(missing !== undefined ? { missing } : {}),
    });
  }
  return {
    profiles,
    defaults: { iterations: 5, width: 1024, height: 768, seed: 42, condition: "B" },
  };
}

/**
 * Reads a start request from a page as gaka paint's options. Only what the start screen offers is
 * taken: the run folder is always a new one under runs/, and a style memo only the one gaka paint
 * would find, so a page can name no file to read.
 */
export function startOptions(
  body: unknown,
  runsDir: string,
  out: string,
): PaintOptions & { approvePlan: boolean } {
  if (typeof body !== "object" || body === null)
    throw new PaintRefused(400, "リクエストの内容がありません");
  const b = body as Record<string, unknown>;
  const text = (key: string) => {
    const v = b[key];
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string") throw new PaintRefused(400, `${key} が文字列ではありません`);
    return v.trim() === "" ? undefined : v.trim();
  };
  const count = (key: string, fallback: number, min: number, max: number) => {
    const v = b[key];
    if (v === undefined || v === null || v === "") return fallback;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
      throw new PaintRefused(400, `${key} は ${min} から ${max} の整数にしてください`);
    }
    return v;
  };
  const amount = (key: string) => {
    const v = b[key];
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new PaintRefused(400, `${key} が数ではありません`);
    }
    return v;
  };
  const flag = (key: string) => b[key] === true;

  // この版から描き直す: a version of a run in runs/, never a path the page names.
  let from: string | undefined;
  if (b.from !== undefined && b.from !== null) {
    const f = b.from as Record<string, unknown>;
    const dir = typeof f.run === "string" ? findRun(runsDir, f.run) : undefined;
    const iteration = f.iteration;
    if (dir === undefined || typeof iteration !== "number" || !Number.isInteger(iteration)) {
      throw new PaintRefused(404, "描き直しの元にする版が見つかりません");
    }
    from = join(dir, `iter-${String(iteration).padStart(2, "0")}.json`);
    if (!existsSync(from)) throw new PaintRefused(404, "描き直しの元にする版が見つかりません");
  }
  const brief = text("brief");
  if (brief === undefined && from === undefined) {
    throw new PaintRefused(400, "お題を入力してください");
  }
  const painter = text("painter");
  const critic = text("critic");
  if (painter === undefined || critic === undefined) {
    throw new PaintRefused(400, "Painter と Critic のモデルを選んでください");
  }
  const condition = text("condition") ?? "B";
  if (!CONDITIONS.includes(condition as ObservationCondition)) {
    throw new PaintRefused(400, "観察条件は A、B、C のどれかにしてください");
  }
  const planner = text("planner");
  const note = text("note");
  const budgetUsd = amount("budgetUsd");
  const targetScore = amount("targetScore");
  return {
    ...(brief !== undefined ? { brief } : {}),
    ...(from !== undefined ? { from } : {}),
    ...(note !== undefined ? { note } : {}),
    painter,
    critic,
    ...(planner !== undefined ? { planner } : {}),
    noPlanner: flag("noPlanner"),
    condition: condition as ObservationCondition,
    iterations: count("iterations", 5, 1, 20),
    retries: 2,
    imageBudget: 4000,
    width: count("width", 1024, 64, 4096),
    height: count("height", 768, 64, 4096),
    seed: count("seed", 42, 0, 2 ** 31 - 1),
    out,
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
    ...(targetScore !== undefined ? { targetScore } : {}),
    noStyle: flag("noStyle"),
    compare: !flag("noCompare"),
    composition: !flag("noComposition"),
    scripts: true,
    // A branch keeps the earlier plan, so there is none to approve.
    approvePlan: from === undefined && !flag("noPlanner") && flag("approvePlan"),
  };
}

/** Checks one answer against the kind of question it answers. */
function checkAnswer(question: PaintQuestion, answer: unknown): PaintAnswer {
  if (question.kind === "change") {
    if (typeof answer !== "boolean") throw new PaintRefused(400, "続けるかどうかを選んでください");
    return answer;
  }
  if (question.kind === "version") {
    if (answer === null || answer === undefined) return undefined;
    const known = question.question.versions.some((v) => v.index === answer);
    if (typeof answer !== "number" || !known) throw new PaintRefused(400, "その版はありません");
    return answer;
  }
  const a = answer as Record<string, unknown> | null;
  if (a?.verdict === "approve" || a?.verdict === "reject") return { verdict: a.verdict };
  if (a?.verdict === "revise" && typeof a.note === "string" && a.note.trim() !== "") {
    if (question.round.revisionsLeft === 0) {
      throw new PaintRefused(400, "これ以上は作り直せません。承認か却下を選んでください");
    }
    return { verdict: "revise", note: a.note.trim() };
  }
  throw new PaintRefused(400, "承認、却下、直してほしい点のどれかを送ってください");
}

export interface PaintRunsOptions {
  runsDir: string;
  /** Starts the child; tests give one that runs in this process's own way. */
  spawn?: () => ChildProcess;
  /** The environment the child gets; API keys are read from it, never sent to the page (D11). */
  env?: NodeJS.ProcessEnv;
}

export class PaintRuns {
  private active: ActivePaint | undefined;
  private child: ChildProcess | undefined;
  private ending: Promise<void> | undefined;

  constructor(private readonly opts: PaintRunsOptions) {}

  /** The run started from the pages, if one goes or was the last to end. */
  state(): ActivePaint | undefined {
    return this.active;
  }

  start(body: unknown): ActivePaint {
    if (this.child !== undefined) {
      throw new PaintRefused(
        409,
        "画面から始めた実行がまだ動いています。終わってから始めてください",
      );
    }
    const name = new Date().toISOString().replace(/[:.]/g, "-");
    const out = join(this.opts.runsDir, name);
    if (existsSync(out))
      throw new PaintRefused(409, "同じ時刻の実行があります。少し待ってください");
    const options = startOptions(body, this.opts.runsDir, out);
    // The same checks as gaka paint, before the child starts: a missing key or profile is said here.
    let setup: ReturnType<typeof preparePaint>;
    try {
      setup = preparePaint(options, { env: this.opts.env ?? process.env });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new PaintRefused(400, message);
    }
    // D8: a run from the pages goes on with nobody watching, so it needs a spending limit, unless
    // no role is billed through an API key.
    if (!setup.unmetered.every(Boolean) && options.budgetUsd === undefined) {
      throw new PaintRefused(400, "画面から始める実行には、予算の上限が必要です");
    }
    const child =
      this.opts.spawn?.() ??
      fork(CHILD, [], {
        cwd: REPO_ROOT,
        execArgv: ["--import", "tsx"],
        env: this.opts.env ?? process.env,
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
    const active: ActivePaint = { run: name, startedAt: new Date().toISOString(), log: [] };
    let errors = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      errors = (errors + chunk.toString("utf8")).slice(-2000);
    });
    // If this process ends first (a second Ctrl+C), the run ends with it, as with 今すぐ止める.
    const mailbox = join(out, "mailbox");
    const endWithServer = () => {
      child.kill("SIGKILL");
      if (existsSync(mailbox)) closeMailbox(mailbox);
    };
    process.once("exit", endWithServer);
    child.on("message", (message: FromChild) => this.receive(active, message));
    child.on("error", (err) => {
      errors = `${errors}\n${err.message}`.slice(-2000);
    });
    this.ending = new Promise((resolve) => {
      child.on("exit", (code, signal) => {
        if (active.ended === undefined) {
          active.ended = {
            status: signal !== null || active.stopping === "now" ? "interrupted" : "error",
            ...(errors.trim() !== "" && active.stopping !== "now"
              ? { error: errors.trim().split("\n").at(-1) ?? "" }
              : code !== 0 && active.stopping !== "now"
                ? { error: `子プロセスが終了しました（${code}）` }
                : {}),
          };
        }
        delete active.question;
        process.off("exit", endWithServer);
        // A workflow must not wait for a request that will never come.
        if (existsSync(mailbox)) closeMailbox(mailbox);
        if (this.child === child) this.child = undefined;
        resolve();
      });
    });
    this.child = child;
    this.active = active;
    this.send({ type: "start", options });
    return active;
  }

  answer(body: unknown): ActivePaint {
    const b = (body ?? {}) as Record<string, unknown>;
    const active = this.running(b.run);
    const question = active.question;
    if (question === undefined || b.question !== question.id) {
      throw new PaintRefused(409, "この質問はもう締め切られています。画面を再読み込みしてください");
    }
    const { id: _, ...asked } = question;
    const answer = checkAnswer(asked as PaintQuestion, b.answer);
    delete active.question;
    this.send({ type: "answer", id: question.id, answer });
    return active;
  }

  /** "break" stops at the next break (D9); "now" ends the child, and the run shows as 中断. */
  stop(body: unknown): ActivePaint {
    const b = (body ?? {}) as Record<string, unknown>;
    const active = this.running(b.run);
    if (b.mode === "now") {
      active.stopping = "now";
      this.child?.kill("SIGKILL");
    } else if (b.mode === "break") {
      active.stopping ??= "break";
      // The child answers an open question for itself once it stops.
      delete active.question;
      this.send({ type: "stop" });
    } else {
      throw new PaintRefused(400, "止め方は break か now にしてください");
    }
    return active;
  }

  /** Stops the run at the next break, as when the server ends, and waits for it to end. */
  async close(): Promise<void> {
    if (this.child === undefined) return;
    this.send({ type: "stop" });
    await this.ending;
  }

  /** The run going now, if the request names it. */
  private running(run: unknown): ActivePaint {
    const active = this.active;
    if (active === undefined || this.child === undefined || active.ended !== undefined) {
      throw new PaintRefused(409, "画面から始めた実行は動いていません");
    }
    if (run !== active.run)
      throw new PaintRefused(409, "別の実行への操作です。画面を再読み込みしてください");
    return active;
  }

  private send(message: ToChild) {
    // A child that has just ended cannot take it; its exit says what became of the run.
    if (this.child?.connected === true) this.child.send(message, () => {});
  }

  private receive(active: ActivePaint, message: FromChild) {
    switch (message.type) {
      case "question":
        active.question = { id: message.id, ...message.question };
        return;
      case "log":
        active.log = [...active.log, message.line].slice(-20);
        return;
      case "refused":
        active.ended = { status: "refused", error: message.message };
        return;
      case "ended":
        delete active.question;
        active.ended = {
          status: message.status,
          ...(message.error !== undefined ? { error: message.error } : {}),
          ...(message.costUsd !== undefined ? { costUsd: message.costUsd } : {}),
        };
        return;
    }
  }
}
