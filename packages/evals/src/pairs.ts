// Blind comparison of live runs by a person. Paintings of the same brief, made with neighbouring
// `pairs` of a suite, are put side by side in a random but repeatable order. The page carries no
// hint of which is which; the key is written to a file of its own.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionRecord } from "@gaka/harness";
import { createRng, deriveSeed } from "@gaka/renderer";
import { renderPainting } from "@gaka/renderer/node";
import { type CaseResult, fileStem, liveCell } from "./run-case.ts";
import type { LivePair, Suite } from "./suite.ts";

export type Answer = "left" | "right" | "same";

export interface PairKey {
  id: string;
  caseId: string;
  brief: string;
  /** Variants without the repeat number; `left` and `right` are the sides they were shown on. */
  left: string;
  right: string;
  /** The variant that comes first in the suite: the one without the setting under test. */
  before: string;
}

export interface Question {
  key: PairKey;
  left: Buffer;
  right: Buffer;
}

/** Fisher-Yates with the project's seeded generator. */
function shuffled<T>(items: T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * Questions for every two neighbouring `pairs` of a case, under the same condition, whose runs both
 * finished with a painting. Neighbours are taken from the suite, not from the results: a pair whose
 * runs failed must not bring the pairs around it together.
 */
export function pairQuestions(suite: Suite, dir: string, results: CaseResult[]): Question[] {
  const painted = (caseId: string, variant: string): Buffer | undefined => {
    const file = join(dir, "sessions", suite.id, caseId, fileStem(variant), "session.json");
    if (!existsSync(file)) return undefined;
    const { finalPainting } = JSON.parse(readFileSync(file, "utf8")) as SessionRecord;
    return finalPainting && renderPainting(finalPainting).png;
  };
  const questions: Omit<Question, "key">[] = [];
  const keys: Omit<PairKey, "id">[] = [];
  const rng = createRng(deriveSeed(0, suite.id, "pairs"));
  for (const c of suite.cases) {
    if (c.kind !== "live-session") continue;
    const finished = new Set(
      results
        .filter((r) => r.suite === suite.id && r.caseId === c.id && r.pass)
        .map((r) => r.variant),
    );
    const compared = c.conditions.flatMap((condition) =>
      c.pairs.slice(1).map((pair, i) => ({
        before: liveCell(c.pairs[i] as LivePair, condition),
        after: liveCell(pair, condition),
      })),
    );
    for (const { before, after } of compared) {
      for (let rep = 1; rep <= (c.repeats ?? 1); rep++) {
        const [a, b] = [before, after].map((v) =>
          finished.has(`${v}#${rep}`) ? painted(c.id, `${v}#${rep}`) : undefined,
        );
        if (a === undefined || b === undefined) continue;
        const flip = rng() < 0.5;
        questions.push(flip ? { left: b, right: a } : { left: a, right: b });
        keys.push({
          caseId: c.id,
          brief: c.brief,
          left: flip ? after : before,
          right: flip ? before : after,
          before,
        });
      }
    }
  }
  const order = shuffled([...questions.keys()], rng);
  return order.map((n, at) => ({
    ...(questions[n] as Omit<Question, "key">),
    key: { id: `q${at + 1}`, ...(keys[n] as Omit<PairKey, "id">) },
  }));
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** One self-contained page. Answers are kept in the browser and copied out as JSON. */
export function pairsPage(questions: Question[]): string {
  const src = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;
  const items = questions.map(
    ({ key, left, right }) => `<section id="${key.id}">
<h2>${key.id.slice(1)} / ${questions.length}</h2>
<p>お題: ${escapeHtml(key.brief)}</p>
<div class="pair"><img alt="左の絵" src="${src(left)}"><img alt="右の絵" src="${src(right)}"></div>
<div class="choices">${(
      [
        ["left", "左が良い"],
        ["same", "同じくらい"],
        ["right", "右が良い"],
      ] as const
    )
      .map(
        ([value, text]) =>
          `<label><input type="radio" name="${key.id}" value="${value}"> ${text}</label>`,
      )
      .join("")}</div>
</section>`,
  );
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>絵の一対比較</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 1400px; margin: 2rem auto; padding: 0 1rem; background: #f6f4ef; color: #1f2a37; }
  section { margin-bottom: 4rem; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
  .pair img { width: 100%; height: auto; }
  .choices { display: flex; justify-content: space-between; margin-top: 1rem; }
  textarea { width: 100%; height: 8rem; }
</style>
</head>
<body>
<h1>絵の一対比較</h1>
<p>お題の絵として良いと思うほうを選んでください。</p>
${items.join("\n")}
<h2>回答</h2>
<p id="left-over"></p>
<textarea id="answers" readonly aria-label="回答のJSON"></textarea>
<script>
  const total = ${questions.length};
  const update = () => {
    const answers = Object.fromEntries(
      [...document.querySelectorAll("input:checked")].map((i) => [i.name, i.value]),
    );
    const rest = total - Object.keys(answers).length;
    document.getElementById("left-over").textContent =
      rest > 0 ? "未回答: " + rest + "問" : "すべて回答しました。下の内容をコピーしてください。";
    document.getElementById("answers").value = JSON.stringify(answers);
  };
  document.addEventListener("change", update);
  update();
</script>
</body>
</html>
`;
}

export interface Tally {
  before: string;
  after: string;
  beforeWins: number;
  afterWins: number;
  same: number;
}

/** Counts the answers per compared setting. Throws on answers that do not belong to the key. */
export function tallyAnswers(keys: PairKey[], answers: Record<string, unknown>): Tally[] {
  const tallies = new Map<string, Tally>();
  const byId = new Map(keys.map((k) => [k.id, k]));
  for (const [id, answer] of Object.entries(answers)) {
    const key = byId.get(id);
    if (key === undefined) throw new Error(`no question '${id}'`);
    if (answer !== "left" && answer !== "right" && answer !== "same")
      throw new Error(`${id}: '${String(answer)}' is not left, right or same`);
    const { before } = key;
    const after = key.left === before ? key.right : key.left;
    const name = `${before} ${after}`;
    const t = tallies.get(name) ?? { before, after, beforeWins: 0, afterWins: 0, same: 0 };
    if (answer === "same") t.same++;
    else if (key[answer] === before) t.beforeWins++;
    else t.afterWins++;
    tallies.set(name, t);
  }
  return [...tallies.values()];
}
