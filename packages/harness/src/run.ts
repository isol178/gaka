// Preparing and saving a painting run, shared by gaka paint and the local pages (docs/plans/web-ui.md,
// P3, D4): profiles, the branch start, the style memo, the adapters that keep every reply, and the
// cassette and recap written at the end. Who asks the questions (a terminal or a page) is up to
// the caller, through the hooks.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type LoadedStart, lineage, loadStart } from "./branch.ts";
import { closeMailbox, openMailbox } from "./model/mailbox.ts";
import { createAdapter, loadProfiles } from "./model/profiles.ts";
import { RecordingAdapter, toCassette } from "./model/recording.ts";
import type { CapabilityProfile } from "./model/types.ts";
import { noteInbox } from "./notes.ts";
import type { ObservationCondition } from "./observe.ts";
import { MODEL_PROFILES_DIR, REPO_ROOT } from "./paths.ts";
import { progressWriter } from "./progress.ts";
import { renderRecap } from "./recap.ts";
import {
  runSession,
  type SessionConfig,
  SessionError,
  type SessionEvent,
  type SessionLimits,
  type SessionRecord,
} from "./session.ts";
import { findStyleFile, loadStyle, type StyleMemo } from "./style.ts";
import { isUnmetered, type Role, recordCostUsd } from "./usage.ts";
import { readGakaVersion } from "./version-read.ts";

/** What a run is asked to do: gaka paint's options, already read as values. */
export interface PaintOptions {
  brief?: string;
  /** An iteration file to branch from, with a person's instruction for the first revision. */
  from?: string;
  note?: string;
  painter: string;
  critic: string;
  /** Default: the Painter's profile. */
  planner?: string;
  noPlanner?: boolean;
  condition: ObservationCondition;
  iterations: number;
  retries: number;
  imageBudget: number;
  width: number;
  height: number;
  seed: number;
  /** The run folder. Default runs/<time>. */
  out?: string;
  /** Runs to the end without asking: needs a budget unless every role is unmetered. */
  auto?: boolean;
  budgetUsd?: number;
  targetScore?: number;
  maxLayers?: number;
  maxOps?: number;
  style?: string;
  noStyle?: boolean;
  compare: boolean;
  composition: boolean;
  /** Offers the Painter the script op (ADR 0008). A branch from a picture with one always does. */
  scripts: boolean;
  approvePlan?: boolean;
}

/** A run that cannot start as asked. The message is for the person who asked. */
export class PaintSetupError extends Error {}

export interface PaintSetup {
  options: PaintOptions;
  brief: string;
  start?: LoadedStart;
  outDir: string;
  style?: StyleMemo;
  profiles: { painter: CapabilityProfile; critic: CapabilityProfile; planner?: CapabilityProfile };
  /** Roles a Claude Code workflow answers: their spend is not known. */
  unmetered: boolean[];
  limits: SessionLimits;
  mailboxDir: string;
  painter: RecordingAdapter;
  critic: RecordingAdapter;
  planner?: RecordingAdapter;
  /** Writes the replies so far, so the run can be replayed. */
  saveCassette: (status: string) => void;
}

/**
 * Checks the options and builds everything a run needs. Throws PaintSetupError, before any call
 * is billed: a missing key or a missing profile fails here.
 */
export function preparePaint(
  o: PaintOptions,
  { env = process.env, mailboxPollMs }: { env?: NodeJS.ProcessEnv; mailboxPollMs?: number } = {},
): PaintSetup {
  let start: LoadedStart | undefined;
  if (o.from !== undefined) {
    if (o.approvePlan) {
      throw new PaintSetupError(
        "gaka paint --from keeps the earlier run's plan, so there is none to approve",
      );
    }
    try {
      start = loadStart(o.from, {
        base: REPO_ROOT,
        ...(o.note !== undefined ? { note: o.note } : {}),
      });
    } catch (err) {
      throw new PaintSetupError(
        `gaka paint --from: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else if (o.note !== undefined) {
    throw new PaintSetupError("--note is the instruction for a branch, so it needs --from");
  }
  const brief = o.brief ?? start?.brief;
  if (!brief) throw new PaintSetupError("a brief is needed");

  if (
    (o.budgetUsd !== undefined && !(o.budgetUsd > 0)) ||
    (o.targetScore !== undefined && !(o.targetScore >= 0 && o.targetScore <= 10))
  ) {
    throw new PaintSetupError("--budget-usd must be above 0 and --target-score between 0 and 10");
  }
  if ([o.maxLayers, o.maxOps].some((n) => n !== undefined && !(Number.isInteger(n) && n >= 1))) {
    throw new PaintSetupError("--max-layers and --max-ops must be whole numbers of 1 or more");
  }
  const limits: SessionLimits = {
    ...(o.maxLayers !== undefined ? { maxLayers: o.maxLayers } : {}),
    ...(o.maxOps !== undefined ? { maxOps: o.maxOps } : {}),
    ...(o.budgetUsd !== undefined ? { budgetUsd: o.budgetUsd } : {}),
    ...(o.targetScore !== undefined ? { targetScore: o.targetScore } : {}),
  };
  if (o.approvePlan && o.noPlanner) {
    throw new PaintSetupError(
      "gaka paint --approve-plan shows the Planner's plan, so it needs a Planner",
    );
  }

  const all = loadProfiles(MODEL_PROFILES_DIR);
  const get = (id: string) => {
    const p = all.get(id);
    if (!p) throw new PaintSetupError(`unknown profile '${id}'`);
    return p;
  };
  const painterProfile = get(o.painter);
  const criticProfile = get(o.critic);
  // The Planner plans the painting and sets the requirements of each revision. It is on by
  // default, with the Painter's model, so findings never go to the Painter unsorted (ADR 0006).
  if (o.planner !== undefined && o.noPlanner) {
    throw new PaintSetupError("--planner and --no-planner cannot be used together");
  }
  const plannerProfile = o.noPlanner ? undefined : get(o.planner ?? o.painter);
  // An unmetered role (a Claude Code workflow answers it) has no spend to hold to a budget; what
  // ends such a run is --iterations.
  const unmetered = [
    painterProfile,
    criticProfile,
    ...(plannerProfile ? [plannerProfile] : []),
  ].map(isUnmetered);
  if (o.budgetUsd !== undefined && unmetered.some(Boolean)) {
    throw new PaintSetupError(
      "--budget-usd cannot be used with a -workflow profile: its spend is not known",
    );
  }
  if (o.auto && !unmetered.every(Boolean) && o.budgetUsd === undefined) {
    throw new PaintSetupError(
      "gaka paint --auto needs --budget-usd <USD>, so an unattended run has a spending limit",
    );
  }
  const outDir = o.out ?? join(REPO_ROOT, "runs", new Date().toISOString().replace(/[:.]/g, "-"));

  // 画風メモ (roadmap item 6): --style, else the nearest GAKA.md above the run folder.
  let style: StyleMemo | undefined;
  try {
    if (o.style !== undefined && o.noStyle) {
      throw new Error("--style and --no-style cannot be used together");
    }
    const styleFile = o.noStyle ? undefined : (o.style ?? findStyleFile(outDir));
    style = styleFile === undefined ? undefined : loadStyle(styleFile);
  } catch (err) {
    throw new PaintSetupError(`gaka paint: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Adapters are built first: a missing key or baseUrl fails here, before any call is billed, and
  // configuration errors (which name env vars) never reach the session error printed later.
  // Every reply is kept so the run can be replayed offline (cassette.json); this costs nothing.
  const mailboxDir = resolve(outDir, "mailbox");
  const adapterFor = (role: Role, profile: CapabilityProfile) =>
    new RecordingAdapter(
      createAdapter(profile, env, {
        dir: mailboxDir,
        role,
        ...(mailboxPollMs !== undefined ? { pollMs: mailboxPollMs } : {}),
      }),
    );
  const painter = adapterFor("painter", painterProfile);
  const critic = adapterFor("critic", criticProfile);
  const planner = plannerProfile ? adapterFor("planner", plannerProfile) : undefined;

  const saveCassette = (status: string) => {
    const cassette = toCassette(
      `Recorded by gaka paint: brief ${JSON.stringify(brief)}, ` +
        `${plannerProfile ? `planner ${plannerProfile.id}, ` : ""}painter ${painterProfile.id}, ` +
        `critic ${criticProfile.id}, condition ${o.condition}, status ${status}` +
        // A replay without the comparisons would read their replies as critiques.
        `${o.compare ? "; replay with compare: true" : ""}` +
        `${o.composition ? "; replay with composition: true" : ""}` +
        `${plannerProfile ? "; replay with requirements: true" : ""}` +
        `${o.scripts ? "; replay with scripts: true" : ""}.`,
      { ...(planner ? { planner } : {}), painter, critic },
    );
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "cassette.json"), `${JSON.stringify(cassette, null, 2)}\n`);
  };

  return {
    options: o,
    brief,
    ...(start !== undefined ? { start } : {}),
    outDir,
    ...(style !== undefined ? { style } : {}),
    profiles: {
      painter: painterProfile,
      critic: criticProfile,
      ...(plannerProfile !== undefined ? { planner: plannerProfile } : {}),
    },
    unmetered,
    limits,
    mailboxDir,
    painter,
    critic,
    ...(planner !== undefined ? { planner } : {}),
    saveCassette,
  };
}

/** Who answers a run's questions, and who hears what it does. */
export interface PaintHooks {
  onEvent?: (event: SessionEvent) => void;
  approve?: SessionConfig["approve"];
  chooseVersion?: SessionConfig["chooseVersion"];
  reviewPlan?: SessionConfig["reviewPlan"];
  /** Stops the run at the next break between steps. */
  signal?: AbortSignal;
  /** Lines for the person following the run. */
  log?: (line: string) => void;
}

export interface PaintResult {
  record: SessionRecord;
  /** Why the run broke off, when it did. */
  error?: string;
  /** Undefined when a role was unmetered. */
  costUsd?: number;
  recapPath: string;
  outDir: string;
}

/** Runs a prepared painting to its end and writes session.json, cassette.json and recap.md. */
export async function runPaint(setup: PaintSetup, hooks: PaintHooks = {}): Promise<PaintResult> {
  const { options: o, outDir, start, style, limits, painter, critic, planner } = setup;
  const log = hooks.log ?? (() => {});
  if (style) log(`画風メモ: ${style.source}`);
  mkdirSync(outDir, { recursive: true });
  const usesMailbox = setup.unmetered.some(Boolean);
  const close = () => closeMailbox(setup.mailboxDir);
  if (usesMailbox) {
    try {
      openMailbox(setup.mailboxDir);
    } catch (err) {
      throw new PaintSetupError(`gaka paint: ${err instanceof Error ? err.message : String(err)}`);
    }
    // However the run ends, so that the workflow does not wait for another request.
    process.once("exit", close);
    log(`Claude Code で次を実行すると進みます: /gaka-paint ${setup.mailboxDir}`);
  }
  const writeProgress = progressWriter(outDir);
  const onEvent = (event: SessionEvent) => {
    writeProgress(event);
    hooks.onEvent?.(event);
  };

  let record: SessionRecord;
  let error: string | undefined;
  try {
    record = await runSession({
      brief: setup.brief,
      // A branch keeps the starting painting's canvas, seed included, so the same version renders
      // the same picture.
      canvas: start?.from.painting.canvas ?? { width: o.width, height: o.height, seed: o.seed },
      painter,
      critic,
      ...(planner ? { planner, requirements: true } : {}),
      maxIterations: o.iterations,
      maxRetries: o.retries,
      observation: o.condition,
      imageTokenBudget: o.imageBudget,
      outDir,
      onEvent,
      ...(Object.keys(limits).length > 0 ? { limits } : {}),
      ...(hooks.approve ? { approve: hooks.approve } : {}),
      ...(hooks.chooseVersion ? { chooseVersion: hooks.chooseVersion } : {}),
      ...(start ? { from: start.from } : {}),
      notes: noteInbox(outDir),
      gaka: readGakaVersion(),
      ...(style ? { style } : {}),
      compare: o.compare,
      composition: o.composition,
      scripts: o.scripts,
      ...(hooks.reviewPlan ? { reviewPlan: hooks.reviewPlan } : {}),
      ...(hooks.signal ? { signal: hooks.signal } : {}),
    });
  } catch (err) {
    // runSession has already written session.json; still report what was spent before failing.
    if (!(err instanceof SessionError)) throw err;
    record = err.record;
    error = err.message;
  } finally {
    if (usesMailbox) {
      close();
      process.off("exit", close);
    }
  }

  setup.saveCassette(record.status);
  // The record keeps each role's model and price, so the recap and `gaka recap` agree on both.
  // Unknown, not zero, when a role was unmetered.
  const costUsd = recordCostUsd(record);
  const recapPath = join(outDir, "recap.md");
  writeFileSync(
    recapPath,
    renderRecap(record, {
      ...(error ? { error } : {}),
      lineage: lineage(record, REPO_ROOT),
    }),
  );
  return {
    record,
    ...(error !== undefined ? { error } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    recapPath,
    outDir,
  };
}
