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
// About two hours without a request. A run that was killed never writes `closed`, so the wait
// for a person's answer must end at some point; running the workflow again picks up from there.
const maxWaits = args?.maxWaits ?? 12;

const RESULT = {
  type: "object",
  required: ["state"],
  properties: {
    state: {
      type: "string",
      enum: ["request", "closed", "waiting"],
      description: "出力の1行目が closed か waiting ならその語。依頼の番号なら request",
    },
    id: { type: "string", description: "state が request のとき、出力の1行目にある3桁の番号" },
    model: {
      type: "string",
      description: "state が request のとき、出力の JSON にある model の値そのまま",
    },
  },
};

// Scripts cannot read files, so agents report the first request without an answer. Looking from
// the start each time lets the workflow be run again without answering a request twice.
const findRequest = (seconds) => `out=waiting
for i in $(seq ${seconds}); do
  if [ -f '${dir}/closed' ]; then out=closed; break; fi
  n=1; while [ -f '${dir}/'"$(printf %03d $n)/done" ]; do n=$((n+1)); done
  id=$(printf %03d $n)
  if [ -d '${dir}/'"$id" ]; then echo "$id"; out=$(cat '${dir}/'"$id/request.json"); break; fi
  sleep 1
done
echo "$out"`;

// The run stops asking while a person reads a plan or a question. A small model waits then, so
// that the model answering the requests does not spend its turns on it.
const waitForRequest = () =>
  agent(
    `次のコマンドを Bash で timeout を 600000 にして1回だけ実行し、出力を報告してください。ほかのことはしません。時間切れになったら state を waiting にします。\n\n${findRequest(570)}`,
    { label: "wait for a request", phase: "Paint", model: "haiku", effort: "low", schema: RESULT },
  );

phase("Paint");
let found = await waitForRequest();
let waits = 0;
let calls = 0;
let answered = "";
while (found?.state !== "closed") {
  if (found === null) throw new Error("次の依頼を確かめられませんでした");
  if (found.state === "waiting") {
    waits += 1;
    if (waits >= maxWaits) {
      log("長時間依頼が届かないので終わります。実行が続いていれば、同じコマンドで再開できます");
      break;
    }
    found = await waitForRequest();
    continue;
  }
  waits = 0;
  const { id, model } = found;
  if (!/^\d{3,}$/.test(id ?? "")) throw new Error(`依頼の番号を読み取れません: ${id}`);
  if (!/^claude-[a-z0-9-]+$/.test(model ?? ""))
    throw new Error(`モデル名を読み取れません: ${model}`);
  if (id === answered) throw new Error(`依頼 ${id} の応答が書き終わっていません`);
  if (calls >= maxCalls) {
    log(`${maxCalls} 件で打ち切りました。同じコマンドで続きから再開できます`);
    break;
  }
  calls += 1;
  answered = id;
  found = await agent(
    `フォルダ ${dir}/${id} に、モデルへの依頼が1件あります。そのモデルとして答えてください。

1. request.json、system.md、prompt.md を最後まで読む。request.json の images にある画像も、すべて Read で開いて見る。label が各画像の説明です。
2. system.md を自分への指示、prompt.md を依頼として読み、求められた応答を自分で考える。応答を生成するスクリプトは書かない。このフォルダの外のファイルや、ほかの番号の依頼は読まない。
3. 応答の本文だけを、Write で ${dir}/${id}/reply.txt に書く。前置きや説明は足さない。
4. 書き終えたら次を実行する: touch '${dir}/${id}/done'
5. 次のコマンドを1回だけ実行し、出力を報告する。続きの依頼には答えない。

${findRequest(90)}`,
    { label: `request ${id} (${model})`, phase: "Paint", model, effort: "high", schema: RESULT },
  );
  if (found === null) throw new Error(`依頼 ${id} に答えられませんでした`);
}
