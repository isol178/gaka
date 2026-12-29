// Usage:
//   pnpm eval:pairs page <results dir> <suite path>     (writes pairs.html and pairs-key.json there)
//   pnpm eval:pairs tally <results dir> <answers.json>  (counts the answers copied from the page)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type PairKey, pairQuestions, pairsPage, tallyAnswers } from "./pairs.ts";
import type { CaseResult } from "./run-case.ts";
import { loadSuite, repoPath } from "./suite.ts";

const [command, resultsDir, file] = process.argv.slice(2);
if ((command !== "page" && command !== "tally") || !resultsDir || !file) {
  console.error("usage: eval:pairs page <results dir> <suite path>");
  console.error("       eval:pairs tally <results dir> <answers.json>");
  process.exit(2);
}
const dir = repoPath(resultsDir);
const keyFile = join(dir, "pairs-key.json");

if (command === "page") {
  const results = readFileSync(join(dir, "results.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as CaseResult);
  const questions = pairQuestions(loadSuite(file), dir, results);
  if (questions.length === 0) {
    console.error("no two finished runs to compare");
    process.exit(1);
  }
  writeFileSync(join(dir, "pairs.html"), pairsPage(questions));
  writeFileSync(
    keyFile,
    `${JSON.stringify(
      questions.map((q) => q.key),
      null,
      2,
    )}\n`,
  );
  console.log(`${questions.length} questions: ${join(dir, "pairs.html")}`);
} else {
  const keys = JSON.parse(readFileSync(keyFile, "utf8")) as PairKey[];
  const answers = JSON.parse(readFileSync(repoPath(file), "utf8")) as Record<string, unknown>;
  for (const t of tallyAnswers(keys, answers)) {
    console.log(`${t.before}: ${t.beforeWins}\n${t.after}: ${t.afterWins}\nsame: ${t.same}\n`);
  }
  console.log(`${Object.keys(answers).length} of ${keys.length} questions answered`);
}
