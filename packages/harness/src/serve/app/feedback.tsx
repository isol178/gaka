// What a person thinks of a run and its versions (docs/plans/web-ui.md, P5). Runs in the browser.

import { useEffect, useState } from "preact/hooks";
import type { IterationRecord } from "../../session.ts";
import type { FeedbackSummary, RunFeedback } from "../feedback-route.ts";
import { fileUrl, getJson, iterFile, once, postJson, usePolled } from "./load.ts";
import { agreementLine, type BlindPair, nextPair } from "./model.ts";
import { Picture } from "./picture.tsx";
import { Button, Field } from "./ui.tsx";

const RATING_LABEL = { good: "良い", bad: "悪い" } as const;

export function AgreementLine() {
  // Kept, so that it does not push the pictures down after someone has come back to them.
  const { value } = usePolled<FeedbackSummary>("/api/feedback", once, { keep: true });
  if (value === undefined) return null;
  return (
    <p class="meta">
      {agreementLine(value.agreement)}（評価 {value.ratings} 件、版の好み {value.preferences} 件）
    </p>
  );
}

/** Good or bad, with a word, for the run or a version; and a blind choice between two versions. */
export function FeedbackPanel({
  run,
  versions,
  onBlind,
}: {
  run: string;
  versions: IterationRecord[];
  onBlind: (blind: boolean) => void;
}) {
  const url = `/api/runs/${encodeURIComponent(run)}/feedback`;
  const [data, setData] = useState<RunFeedback | undefined>(undefined);
  const [target, setTarget] = useState<string>("run");
  const [note, setNote] = useState("");
  const [status, setStatus] = useState("");
  const [round, setRound] = useState(0);
  useEffect(() => {
    let stop = false;
    getJson<RunFeedback>(url)
      .then((d) => !stop && setData(d))
      .catch((err: unknown) => !stop && setStatus(`評価を読み込めません（${String(err)}）`));
    return () => {
      stop = true;
    };
  }, [url, round]);
  const send = async (body: Record<string, unknown>, done: string) => {
    const r = await postJson(url, body);
    setStatus(r.ok ? done : `保存できませんでした（${r.error}）`);
    if (r.ok) setRound((n) => n + 1);
    return r.ok;
  };
  const version = target === "run" ? null : Number(target);
  const current = data?.ratings.find((r) => r.version === version);
  const rate = async (rating: "good" | "bad") => {
    if (await send({ kind: "rating", version, rating, note }, "評価を保存しました")) setNote("");
  };
  const name = (v: number | null) => (v === null ? "この実行" : `反復 ${v}`);
  return (
    <section class="feedback panel" aria-labelledby="feedback-title">
      <h2 id="feedback-title">評価</h2>
      <p class="meta">
        入力はすべて任意です。この PC の実行フォルダに保存するだけで、モデルには渡しません。
      </p>
      <Field label="対象">
        <select value={target} onChange={(e) => setTarget(e.currentTarget.value)}>
          <option value="run">この実行</option>
          {(data?.versions ?? versions.map((v) => v.index)).map((v) => (
            <option key={v} value={String(v)}>
              反復 {v}
            </option>
          ))}
        </select>
      </Field>
      <Field label="ひとこと（任意）">
        <input value={note} maxLength={1000} onInput={(e) => setNote(e.currentTarget.value)} />
      </Field>
      <div class="buttons">
        <Button onClick={() => rate("good")}>良い</Button>
        <Button onClick={() => rate("bad")}>悪い</Button>
      </div>
      {current !== undefined && (
        <p>
          {name(current.version)}のいまの評価: {RATING_LABEL[current.rating]}
          {current.note !== undefined ? `（${current.note}）` : ""}{" "}
          <Button
            onClick={() => send({ kind: "withdraw", target: current.id }, "評価を取り消しました")}
          >
            取り消す
          </Button>
        </p>
      )}
      {data !== undefined && data.skipped > 0 && (
        <p class="warn">読み込めない行が {data.skipped} 行あったため、スキップしました。</p>
      )}
      {data !== undefined && (
        <BlindCompare
          run={run}
          // Only this run's versions: a folder painted in again keeps the earlier run's files.
          versions={versions.filter((v) => data.versions.includes(v.index))}
          data={data}
          onSend={send}
          onBlind={onBlind}
        />
      )}
      <p aria-live="polite" class="meta">
        {status}
      </p>
    </section>
  );
}

/**
 * Two versions side by side, without their numbers or scores until the person has chosen, so
 * that neither sways the choice. Then what they were, and what the Critic said of the same two.
 */
function BlindCompare(props: {
  run: string;
  versions: IterationRecord[];
  data: RunFeedback;
  onSend: (body: Record<string, unknown>, done: string) => Promise<boolean>;
  onBlind: (blind: boolean) => void;
}) {
  const [pair, setPair] = useState<BlindPair | undefined>(undefined);
  const [chosen, setChosen] = useState<number | null | undefined>(undefined);
  const [started, setStarted] = useState(false);
  const blind = started && pair !== undefined && chosen === undefined;
  useEffect(() => {
    props.onBlind(blind);
  }, [blind]);
  useEffect(() => () => props.onBlind(false), []);
  const start = () => {
    setPair(nextPair(props.versions, props.data.preferences));
    setChosen(undefined);
    setStarted(true);
  };
  if (props.versions.length < 2) return null;
  if (!started) {
    return (
      <div class="blind">
        <h3>2つの版を比べる</h3>
        <p class="meta">{agreementLine(props.data.agreement)}</p>
        <Button onClick={start}>比べ始める</Button>
      </div>
    );
  }
  if (pair === undefined) {
    return <p class="meta">比べていない組はもうありません。</p>;
  }
  const pick = async (picked: number | null) => {
    const ok = await props.onSend(
      { kind: "preference", versions: [pair.left, pair.right], picked },
      "好みを保存しました",
    );
    if (ok) setChosen(picked);
  };
  const image = (v: number, side: string) => (
    <Picture src={fileUrl(props.run, `${iterFile(v)}.png`)} alt={`${side}の版`} />
  );
  return (
    <div class="blind">
      <h3>どちらが好きですか</h3>
      <div class="side-by-side">
        <figure>
          {image(pair.left, "左")}
          <figcaption>{chosen === undefined ? "左" : `左: 反復 ${pair.left}`}</figcaption>
        </figure>
        <figure>
          {image(pair.right, "右")}
          <figcaption>{chosen === undefined ? "右" : `右: 反復 ${pair.right}`}</figcaption>
        </figure>
      </div>
      {chosen === undefined ? (
        <div class="buttons">
          <Button onClick={() => setStarted(false)}>キャンセル</Button>
          <Button onClick={() => pick(pair.left)}>左が好き</Button>
          <Button onClick={() => pick(pair.right)}>右が好き</Button>
          <Button onClick={() => pick(null)}>決められない</Button>
        </div>
      ) : (
        <>
          <p>
            {pair.critic === undefined
              ? "この2つは Critic が直接は比べていません。"
              : pair.critic.picked === null
                ? `Critic はこの2つを比べて、どちらとも選びませんでした（${pair.critic.verdict}）。`
                : pair.critic.picked === chosen
                  ? `Critic も同じ版を選んでいました（反復 ${pair.critic.picked}、${pair.critic.verdict}）。`
                  : `Critic は反復 ${pair.critic.picked} を選んでいました（${pair.critic.verdict}）。`}
          </p>
          <Button onClick={start}>次の組を比べる</Button>
        </>
      )}
    </div>
  );
}
