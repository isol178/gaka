// Usage: pnpm gaka paint --brief "..." --painter <profile> --critic <profile> [options]
//        pnpm gaka recap <runDir>   (rebuild recap.md from a run's session.json; no model calls)
//        pnpm gaka watch [runDir] [--port N]   (a local page that shows the painting as it is made)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createAdapter, loadProfiles } from "./model/profiles.ts";
import { RecordingAdapter, toCassette } from "./model/recording.ts";
import { costUsd } from "./model/types.ts";
import type { ObservationCondition } from "./observe.ts";
import { MODEL_PROFILES_DIR, REPO_ROOT } from "./paths.ts";
import { formatProgressLine, progressWriter } from "./progress.ts";
import { renderRecap } from "./recap.ts";
import { runSession, SessionError, type SessionEvent, type SessionRecord } from "./session.ts";
import { startWatchServer } from "./watch/server.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    brief: { type: "string" },
    painter: { type: "string" },
    critic: { type: "string" },
    planner: { type: "string" },
    condition: { type: "string", default: "B" },
    iterations: { type: "string", default: "5" },
    retries: { type: "string", default: "2" },
    "image-budget": { type: "string", default: "4000" },
    width: { type: "string", default: "1024" },
    height: { type: "string", default: "768" },
    seed: { type: "string", default: "42" },
    out: { type: "string" },
    port: { type: "string", default: "4173" },
  },
});

if (positionals[0] === "recap") {
  const runDir = positionals[1];
  if (!runDir) {
    console.error("usage: gaka recap <runDir>");
    process.exit(2);
  }
  const saved = JSON.parse(readFileSync(join(runDir, "session.json"), "utf8")) as SessionRecord;
  const recapPath = join(runDir, "recap.md");
  writeFileSync(recapPath, renderRecap(saved));
  console.log(recapPath);
  process.exit(0);
}

if (positionals[0] === "watch") {
  const runsDir = join(REPO_ROOT, "runs");
  const watch = await startWatchServer({
    ...(positionals[1] ? { runDir: positionals[1] } : {}),
    runsDir,
    port: Number(values.port),
  });
  console.error(
    `${watch.url} で${positionals[1] ? ` ${positionals[1]} ` : "最新の実行"}を表示しています（Ctrl+C で終了）`,
  );
  await new Promise(() => {});
}

if (positionals[0] !== "paint" || !values.brief || !values.painter || !values.critic) {
  console.error(
    'usage: gaka paint --brief "<text>" --painter <profile-id> --critic <profile-id> ' +
      "[--planner <profile-id>] [--condition A|B|C] [--iterations N] [--out dir]\n" +
      "       gaka recap <runDir>\n" +
      "       gaka watch [runDir] [--port N]\n" +
      `profiles: ${[...loadProfiles(MODEL_PROFILES_DIR).keys()].join(", ")}`,
  );
  process.exit(2);
}

const profiles = loadProfiles(MODEL_PROFILES_DIR);
const get = (id: string) => {
  const p = profiles.get(id);
  if (!p) throw new Error(`unknown profile '${id}'`);
  return p;
};
const painterProfile = get(values.painter);
const criticProfile = get(values.critic);
const plannerProfile = values.planner ? get(values.planner) : undefined;
const outDir =
  values.out ?? join(REPO_ROOT, "runs", new Date().toISOString().replace(/[:.]/g, "-"));

// Adapters are built first: a missing key or baseUrl fails here, before any call is billed, and
// configuration errors (which name env vars) never reach the session error printed below.
// Every reply is kept so the run can be replayed offline (cassette.json); this costs nothing extra.
const painter = new RecordingAdapter(createAdapter(painterProfile));
const critic = new RecordingAdapter(createAdapter(criticProfile));
const planner = plannerProfile ? new RecordingAdapter(createAdapter(plannerProfile)) : undefined;

// Progress goes to stderr (one line per step) and to latest.png + progress.json in outDir, so the
// painting can be followed while it is made; stdout keeps only the final JSON.
mkdirSync(outDir, { recursive: true });
const maxIterations = Number(values.iterations);
const writeProgress = progressWriter(outDir);
const onEvent = (event: SessionEvent) => {
  writeProgress(event);
  const line = formatProgressLine(event, maxIterations);
  if (line !== undefined) console.error(line);
};

console.error(`途中の絵は別のターミナルで pnpm gaka watch ${outDir} を開くと見られます`);

let record: SessionRecord;
let error: string | undefined;
try {
  record = await runSession({
    brief: values.brief,
    canvas: {
      width: Number(values.width),
      height: Number(values.height),
      seed: Number(values.seed),
    },
    painter,
    critic,
    ...(planner ? { planner } : {}),
    maxIterations,
    maxRetries: Number(values.retries),
    observation: values.condition as ObservationCondition,
    imageTokenBudget: Number(values["image-budget"]),
    outDir,
    onEvent,
  });
} catch (err) {
  // runSession has already written session.json; still report what was spent before failing.
  if (!(err instanceof SessionError)) throw err;
  record = err.record;
  error = err.message;
}

const cassette = toCassette(
  `Recorded by gaka paint: brief ${JSON.stringify(values.brief)}, ` +
    `${plannerProfile ? `planner ${plannerProfile.id}, ` : ""}painter ${painterProfile.id}, ` +
    `critic ${criticProfile.id}, condition ${values.condition}, status ${record.status}.`,
  { ...(planner ? { planner } : {}), painter, critic },
);
writeFileSync(join(outDir, "cassette.json"), `${JSON.stringify(cassette, null, 2)}\n`);

const cost =
  (plannerProfile ? costUsd(plannerProfile, record.usage.planner) : 0) +
  costUsd(painterProfile, record.usage.painter) +
  costUsd(criticProfile, record.usage.critic);
const recapPath = join(outDir, "recap.md");
writeFileSync(
  recapPath,
  renderRecap(record, {
    models: {
      ...(plannerProfile ? { planner: plannerProfile.id } : {}),
      painter: painterProfile.id,
      critic: criticProfile.id,
    },
    costUsd: Number(cost.toFixed(4)),
    ...(error ? { error } : {}),
  }),
);

console.log(
  JSON.stringify(
    {
      status: record.status,
      ...(error ? { error } : {}),
      iterations: record.iterations.length,
      finalScore: record.finalScore,
      usage: record.usage,
      costUsd: Number(cost.toFixed(4)),
      outDir,
      recap: recapPath,
    },
    null,
    2,
  ),
);
if (error) process.exitCode = 1;
