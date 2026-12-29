// The prompt book (pnpm prompts): every kind of request the harness sends, on one page. The requests
// are captured from replay cases, not rebuilt from sample values, so the page shows what a model
// really gets. No model is called. A new kind of prompt needs an entry in ENTRIES.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  loadProfiles,
  MODEL_PROFILES_DIR,
  type ModelRequest,
  REPO_ROOT,
  ScriptedAdapter,
} from "@gaka/harness";
import { judge } from "./judge.ts";
import { type ReplayRole, runCase } from "./run-case.ts";
import { loadSuite } from "./suite.ts";

type Role = ReplayRole | "judge";

interface Entry {
  id: string;
  role: Role;
  title: string;
  when: string;
  /** What builds it, as exported from the harness. */
  source: string[];
  /** The replay case it is taken from: the first request of the role that `has` this text. */
  caseId?: string;
  has?: string;
}

export interface PromptPage extends Entry {
  system: string;
  prompt: string;
  images: string[];
}

const ROLE_LABEL: Record<Role, string> = {
  planner: "Planner",
  painter: "Painter",
  critic: "Critic",
  judge: "審査（ライブ評価）",
};

const ENTRIES: Entry[] = [
  {
    id: "plan",
    role: "planner",
    title: "計画を立てる",
    when: "最初に1回。Planner を使うとき（既定）",
    source: ["PLANNER_COMPOSITION_SYSTEM", "plannerPrompt"],
    caseId: "plan-names-focus-and-order",
    has: "Return the plan JSON.",
  },
  {
    id: "plan-no-composition",
    role: "planner",
    title: "計画を立てる（構図の講評なし）",
    when: "--no-composition を付けたとき",
    source: ["PLANNER_SYSTEM", "plannerPrompt"],
    caseId: "planned-retry-then-done-B",
    has: "Return the plan JSON.",
  },
  {
    id: "plan-revise",
    role: "planner",
    title: "計画を作り直す",
    when: "--approve-plan で、人が計画の修正を求めたとき。この例は構図の講評なしで、既定の設定ならシステムプロンプトは「計画を立てる」と同じになる",
    source: ["PLANNER_SYSTEM", "plannerRevisePrompt"],
    caseId: "plan-revised-then-approved",
    has: "asks for this change:",
  },
  {
    id: "requirements",
    role: "planner",
    title: "指摘を要件にまとめる",
    when: "描き直しの前に毎回。Planner を使うとき（既定）",
    source: ["REQUIREMENTS_SYSTEM", "requirementsPrompt"],
    caseId: "composition-finding-becomes-a-requirement",
    has: "Return the requirements JSON.",
  },
  {
    id: "requirements-two-versions",
    role: "planner",
    title: "描き直す版も選んで要件にまとめる",
    when: "最新の版と1つ前の版のどちらから描き直すかも Planner が決めるとき",
    source: ["REQUIREMENTS_SYSTEM", "requirementsPrompt"],
    caseId: "planner-goes-back-to-the-version-before",
    has: 'Version "previous"',
  },
  {
    id: "paint-planned",
    role: "painter",
    title: "最初の絵を描く",
    when: "計画があるとき（既定）",
    source: ["PAINTER_SYSTEM", "painterFirstPrompt"],
    caseId: "plan-names-focus-and-order",
    has: "Return the full painting JSON.",
  },
  {
    id: "paint-unplanned",
    role: "painter",
    title: "最初の絵を描く（計画なし）",
    when: "--no-planner を付けたとき",
    source: ["PAINTER_SYSTEM", "painterFirstPrompt"],
    caseId: "retry-then-done-B",
    has: "Choose the layers yourself",
  },
  {
    id: "paint-scripts",
    role: "painter",
    title: "形を JavaScript で計算できるとき",
    when: "--scripts を付けたとき、または --from の絵に script 命令があるとき。Painter のシステムプロンプトのスキーマに script が加わる",
    source: ["PAINTER_SCRIPT_SYSTEM"],
    caseId: "script-error-goes-back-with-its-line",
    has: "Choose the layers yourself",
  },
  {
    id: "revise-requirements",
    role: "painter",
    title: "要件に沿って描き直す",
    when: "2枚目以降。Planner が要件を決めたとき（既定）",
    source: ["PAINTER_SYSTEM", "painterRevisePrompt"],
    caseId: "composition-finding-becomes-a-requirement",
    has: "The Planner set these requirements",
  },
  {
    id: "revise-fixes",
    role: "painter",
    title: "Critic の指示に沿って描き直す",
    when: "Planner を使わないとき、または Planner が使える要件を返さなかったとき",
    source: ["PAINTER_SYSTEM", "painterRevisePrompt"],
    caseId: "revises-every-layer-the-fixes-name",
    has: "Critic's requested fixes",
  },
  {
    id: "revise-note",
    role: "painter",
    title: "人の指示を加えて描き直す",
    when: "gaka note や --note の指示があり、要件がないとき。要件があるときは、要件の前に人の指示が入る",
    source: ["PAINTER_SYSTEM", "painterRevisePrompt"],
    caseId: "note-reaches-next-revision",
    has: "The person asks for",
  },
  {
    id: "paint-style",
    role: "painter",
    title: "画風メモがあるとき",
    when: "GAKA.md または --style があるとき、Planner と Painter のすべてのプロンプトの末尾に付く",
    source: ["withStyle"],
    caseId: "style-memo-with-plan",
    has: "Style memo from the person",
  },
  {
    id: "retry",
    role: "painter",
    title: "返答を差し戻す",
    when: "どの役割でも、返答が規定を満たさないとき。元のプロンプトの末尾に理由を足して、もう一度送る",
    source: ["retryPrompt"],
    caseId: "retry-then-done-B",
    has: "Your previous reply was rejected:",
  },
  {
    id: "critique",
    role: "critic",
    title: "講評する",
    when: "絵ができるたび（既定）",
    source: ["CRITIC_COMPOSITION_SYSTEM", "criticPrompt"],
    caseId: "plan-names-focus-and-order",
  },
  {
    id: "critique-checks",
    role: "critic",
    title: "要件を確かめて講評する",
    when: "要件に沿って描き直した版を見るとき（既定）",
    source: ["CRITIC_COMPOSITION_SYSTEM", "criticPrompt"],
    caseId: "composition-finding-becomes-a-requirement",
    has: "This version was painted to meet these requirements:",
  },
  {
    id: "critique-no-composition",
    role: "critic",
    title: "講評する（構図の講評なし）",
    when: "--no-composition を付けたとき、または Critic に絵の全体の画像を渡せないとき",
    source: ["CRITIC_SYSTEM", "criticPrompt"],
    caseId: "planned-retry-then-done-B",
  },
  {
    id: "critique-style",
    role: "critic",
    title: "画風メモがあるとき",
    when: "GAKA.md または --style があるとき、講評と比較のプロンプトの末尾に付く",
    source: ["withStyleToJudge"],
    caseId: "style-memo-with-plan",
    has: "Style memo from the person",
  },
  {
    id: "compare",
    role: "critic",
    title: "2つの版を比べる",
    when: "描き直すたびに、画像の順番を入れ替えて2回（既定）",
    source: ["COMPARE_SYSTEM", "comparePrompt"],
    caseId: "compares-a-revision-with-the-version-before",
    has: "The first image is the first version",
  },
  {
    id: "judge",
    role: "judge",
    title: "完成した絵を採点する",
    when: "ライブ評価で、審査用のモデルを指定したとき。gaka paint では使わない",
    source: ["JUDGE_SYSTEM"],
  },
];

/** Replays the cases the entries name and picks each entry's request. Throws when one is not sent. */
export async function collectPrompts(): Promise<PromptPage[]> {
  const suite = loadSuite("evals/suites/replay.json");
  const profiles = loadProfiles(MODEL_PROFILES_DIR);
  const sent = new Map<string, { role: ReplayRole; req: ModelRequest }[]>();
  for (const id of new Set(ENTRIES.flatMap((e) => e.caseId ?? []))) {
    const found = suite.cases.find((c) => c.id === id);
    if (found === undefined) throw new Error(`prompt book: no replay case '${id}'`);
    const requests: { role: ReplayRole; req: ModelRequest }[] = [];
    // Whether the case passes is the evals' business; the page only needs what was sent.
    await runCase(found, {
      suite: suite.id,
      profiles,
      env: {},
      spentUsd: 0,
      maxCostUsd: 0,
      onRequest: (role, req) => requests.push({ role, req }),
    });
    sent.set(id, requests);
  }
  const judged = await judgeRequest();
  return ENTRIES.map((e) => {
    const req =
      e.caseId === undefined
        ? judged
        : sent.get(e.caseId)?.find((s) => s.role === e.role && s.req.prompt.includes(e.has ?? ""))
            ?.req;
    if (req === undefined) {
      throw new Error(`prompt book: case '${e.caseId}' sent nothing for '${e.id}' (${e.title})`);
    }
    const { system, prompt, images = [] } = req;
    return { ...e, system, prompt, images: images.map((im) => im.label) };
  });
}

/** The judge only runs live, so it is asked here with a scripted reply and a stand-in image. */
async function judgeRequest(): Promise<ModelRequest | undefined> {
  const profile = loadProfiles(MODEL_PROFILES_DIR).get("scripted");
  if (profile === undefined) throw new Error("prompt book: no profile 'scripted'");
  const model = new ScriptedAdapter(profile, [{ text: '{"score": 0}' }]);
  await judge(model, "A quiet mountain lake at dawn", Buffer.alloc(24));
  return model.requests[0];
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** JSON longer than this is folded, so the wording around it stays in view. */
const FOLD_CHARS = 240;

function lineHtml(line: string, code: string): string {
  const at = line.search(/[{[]/);
  if (line.length > FOLD_CHARS && at >= 0) {
    try {
      const json = JSON.stringify(JSON.parse(line.slice(at)), null, 2);
      const head = at === 0 ? "JSON" : line.slice(0, at).trim();
      return `<details><summary>${escapeHtml(head)}（${line.length - at} 文字）</summary><pre>${escapeHtml(json)}</pre></details>`;
    } catch {
      // Not JSON after all: show the line as it is.
    }
  }
  const fixed = line.trim() === "" || code.includes(line);
  return `<div${fixed ? "" : ' class="filled"'}>${escapeHtml(line) || "&nbsp;"}</div>`;
}

const textHtml = (text: string, code: string) =>
  `<div class="text">${text
    .split("\n")
    .map((l) => lineHtml(l, code))
    .join("")}</div>`;

export function renderPromptBook(pages: PromptPage[]): string {
  // A line that stands in the code word for word is fixed; any other line had something filled in or added.
  const code = ["harness/src/prompts.ts", "harness/src/style.ts", "evals/src/judge.ts"]
    .map((f) => readFileSync(join(REPO_ROOT, "packages", f), "utf8"))
    .join("\n");
  const roles = [...new Set(pages.map((p) => p.role))];
  const firstWith = new Map<string, PromptPage>();
  for (const p of pages) if (!firstWith.has(p.system)) firstWith.set(p.system, p);

  const nav = roles
    .map(
      (r) =>
        `<h2>${ROLE_LABEL[r]}</h2><ul>${pages
          .filter((p) => p.role === r)
          .map((p) => `<li><a href="#${p.id}">${escapeHtml(p.title)}</a></li>`)
          .join("")}</ul>`,
    )
    .join("\n");

  const section = (p: PromptPage) => {
    const first = firstWith.get(p.system) ?? p;
    const system =
      first === p
        ? textHtml(p.system, code)
        : `<p class="same"><a href="#${first.id}">「${escapeHtml(first.title)}」</a>と同じ</p>`;
    return `<section id="${p.id}">
<h3><span>${ROLE_LABEL[p.role]}</span> ${escapeHtml(p.title)}</h3>
<dl>
<dt>送るとき</dt><dd>${escapeHtml(p.when)}</dd>
<dt>コード</dt><dd>${p.source.map((s) => `<code>${s}</code>`).join(" ")}</dd>
<dt>添える画像</dt><dd>${p.images.map((i) => `<code>${escapeHtml(i)}</code>`).join(" ") || "なし"}</dd>
${p.caseId === undefined ? "" : `<dt>例の出典</dt><dd>replay のケース <code>${p.caseId}</code></dd>\n`}</dl>
<h4>システムプロンプト（${p.system.length} 文字）</h4>
${system}
<h4>ユーザープロンプト（${p.prompt.length} 文字）</h4>
${textHtml(p.prompt, code)}
</section>`;
  };

  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gaka のプロンプト一覧</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; background: #f6f4ef; color: #1f2a37; line-height: 1.6;
    display: grid; grid-template-columns: 17rem minmax(0, 1fr); }
  nav { position: sticky; top: 0; height: 100vh; overflow-y: auto; box-sizing: border-box; padding: 1.25rem;
    border-right: 1px solid #d9d4c7; font-size: .9rem; }
  nav h1 { font-size: 1.1rem; margin: 0; }
  nav h2 { font-size: .9rem; margin: 1.25rem 0 .25rem; }
  nav ul { list-style: none; margin: 0; padding: 0; }
  nav li { margin: .3rem 0; }
  a { color: #1d5c86; }
  main { padding: 1.25rem 2rem 4rem; max-width: 64rem; }
  section { margin-bottom: 3.5rem; scroll-margin-top: 1rem; }
  h3 { font-size: 1.25rem; margin: 0 0 .5rem; }
  h3 span { color: #52606d; font-weight: 400; }
  h4 { font-size: .95rem; margin: 1.25rem 0 .4rem; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: .15rem 1rem; margin: 0; font-size: .9rem; }
  dt { color: #52606d; }
  dd { margin: 0; }
  .text { background: #fff; border: 1px solid #d9d4c7; border-radius: 4px; padding: .75rem 1rem;
    font: .84rem/1.65 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
  .filled, details { background: #fdf0cf; }
  summary { cursor: pointer; }
  .text pre { margin: 0; padding: .5rem 1rem; max-height: 30rem; overflow: auto; font: inherit; white-space: pre-wrap; }
  .same { margin: 0; font-size: .9rem; }
  @media (max-width: 800px) {
    body { display: block; }
    nav { position: static; height: auto; border-right: 0; border-bottom: 1px solid #d9d4c7; }
    main { padding: 1.25rem; }
  }
</style>
</head>
<body>
<nav>
<h1>Gaka のプロンプト一覧</h1>
<p><span class="filled">色の付いた行</span>は、実行時の値やスキーマが入る行と、条件によって文が変わる行です。長い JSON は折りたたみ、開くと整形して表示します。</p>
${nav}
</nav>
<main>
${pages.map(section).join("\n")}
</main>
</body>
</html>
`;
}
