export const meta = {
  name: "gaka-paint",
  description: "gaka paint が書き出した依頼に、指定されたモデルのサブエージェントが1件ずつ答える",
  whenToUse:
    "末尾が -workflow のプロファイルで gaka paint を起動したあと。引数は、その実行の mailbox フォルダの絶対パス",
  phases: [{ title: "Paint", detail: "依頼1件につき1つのサブエージェント" }],
};

// The harness keeps the loop (validation, retries, rendering, comparison). This only stands in for
// the model: one fresh subagent per request, so no role sees what another was told.
const dir = typeof args === "string" ? args.trim() : args?.mailbox;
if (!dir?.startsWith("/")) throw new Error("mailbox フォルダの絶対パスを引数に渡してください");
const maxCalls = args?.maxCalls ?? 40;

const RESULT = {
  type: "object",
  required: ["next"],
  properties: {
    next: {
      type: "string",
      description:
        "次の依頼の request.json にある model の値そのまま。closed か、何も出なければ空文字",
    },
  },
};

// Scripts cannot read files, so each agent reports which model the next request names.
const waitFor = (id) =>
  `for i in $(seq 100); do [ -d '${dir}/${id}' ] && cat '${dir}/${id}/request.json' && break; [ -f '${dir}/closed' ] && echo closed && break; sleep 1; done
   何も出なければ、もう一度だけ実行する。`;

phase("Paint");
const first = await agent(
  `次を実行し、出てきた JSON の model の値を next として返してください。ほかのことはしません。\n${waitFor("001")}`,
  { label: "first request", phase: "Paint", model: "haiku", effort: "low", schema: RESULT },
);
// An agent may pass on the word the wait printed instead of an empty string.
const named = (next) => (next === "closed" ? "" : (next ?? ""));
let model = named(first?.next);
for (let n = 1; model !== "" && n <= maxCalls; n++) {
  if (!/^claude-[a-z0-9-]+$/.test(model)) throw new Error(`モデル名が読めません: ${model}`);
  const id = String(n).padStart(3, "0");
  const next = String(n + 1).padStart(3, "0");
  const result = await agent(
    `フォルダ ${dir}/${id} に、モデルへの依頼が1件あります。あなたがそのモデルとして答えてください。

1. request.json、system.md、prompt.md を最後まで読む。request.json の images にある画像も、すべて Read で開いて見る。label が各画像の説明です。
2. system.md をあなたへの指示、prompt.md を依頼として、求められた応答を自分で考える。応答を生成するスクリプトは書かない。このフォルダの外のファイルや、ほかの番号の依頼は読まない。
3. 応答の本文だけを、Write で ${dir}/${id}/reply.txt に書く。前置きや説明は足さない。
4. 書き終えたら次を実行する: touch '${dir}/${id}/done'
5. 次を実行して、続きの依頼があるかを確かめる: ${waitFor(next)}`,
    { label: `request ${id} (${model})`, phase: "Paint", model, effort: "high", schema: RESULT },
  );
  if (result === null) throw new Error(`依頼 ${id} に答えられませんでした`);
  model = named(result.next);
}
if (model !== "") log(`${maxCalls} 件で打ち切りました。続きの依頼には答えていません`);
