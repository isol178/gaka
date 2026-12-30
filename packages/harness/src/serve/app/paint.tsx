// The run started from these pages: what it asks the person, and stopping it (docs/plans/web-ui.md,
// P3). Runs in the browser.

import { useEffect, useState } from "preact/hooks";
import { gazePlanLines } from "../../labels.ts";
import { versionName } from "../../rewind.ts";
import type { PaintAnswer } from "../paint-protocol.ts";
import type { ActivePaint } from "../paint-runs.ts";
import { usePolled } from "./load.ts";
import { stateLabel } from "./model.ts";
import { BUSY_MS } from "./poll.ts";
import { postPaint } from "./start.tsx";
import { Button, Field } from "./ui.tsx";

export type PaintState = { active: ActivePaint | null };

/**
 * The run this atelier shows, when it was started from these pages: its questions for the person,
 * the command a workflow waits for, and the two ways to stop (D9).
 */
export function PaintControl(props: { run: string; onWaiting: (waiting: boolean) => void }) {
  const { value } = usePolled<PaintState>("/api/paint", (p) =>
    p.active?.run === props.run && p.active.ended === undefined ? BUSY_MS : undefined,
  );
  const [status, setStatus] = useState("");
  const [confirmNow, setConfirmNow] = useState(false);
  /** The question answered last, hidden until the next poll shows the run has moved on. */
  const [answered, setAnswered] = useState<number | undefined>(undefined);
  const a = value?.active;
  const mine = a !== null && a !== undefined && a.run === props.run ? a : undefined;
  const waiting = mine?.question !== undefined && mine.ended === undefined;
  useEffect(() => props.onWaiting(waiting), [waiting]);
  if (mine === undefined) return null;
  if (mine.ended !== undefined) {
    return (
      <div class="paint-control panel">
        <p>
          画面から始めた実行は終わりました（{stateLabel(mine.ended.status)}）。
          {mine.ended.error !== undefined && <span class="warn">{mine.ended.error}</span>}
        </p>
      </div>
    );
  }
  const answer = async (value: PaintAnswer) => {
    setStatus("");
    setAnswered(mine.question?.id);
    const error = await postPaint("/api/paint/answer", {
      run: mine.run,
      question: mine.question?.id,
      answer: value ?? null,
    });
    if (error !== undefined) setAnswered(undefined);
    setStatus(error ?? "回答を送信しました");
  };
  const stop = async (mode: "break" | "now") => {
    setConfirmNow(false);
    const error = await postPaint("/api/paint/stop", { run: mine.run, mode });
    setStatus(
      error ??
        (mode === "break"
          ? "実行中の呼び出しが終わったら、記録を保存して止まります"
          : "止めました"),
    );
  };
  const commands = mine.log.filter((l) => l.includes("/gaka-paint"));
  return (
    <div class="paint-control panel">
      {commands.map((line) => (
        <p key={line}>
          {line.slice(0, line.indexOf("/gaka-paint"))}
          <code>{line.slice(line.indexOf("/gaka-paint"))}</code>
        </p>
      ))}
      {mine.question !== undefined && mine.question.id !== answered && (
        <Question key={mine.question.id} question={mine.question} onAnswer={answer} />
      )}
      <div class="buttons">
        <Button onClick={() => stop("break")} disabled={mine.stopping !== undefined}>
          区切りのよいところで止める
        </Button>
        {confirmNow ? (
          <>
            <span>送信済みの呼び出しには料金がかかることがあります。今すぐ止めますか？</span>
            <Button kind="danger" onClick={() => stop("now")}>
              今すぐ止める
            </Button>
            <Button onClick={() => setConfirmNow(false)}>キャンセル</Button>
          </>
        ) : (
          <Button onClick={() => setConfirmNow(true)} disabled={mine.stopping === "now"}>
            今すぐ止める…
          </Button>
        )}
      </div>
      <p class="meta" role="status">
        {mine.stopping === "break" && status === "" ? "区切りのよいところで止めます" : status}
      </p>
    </div>
  );
}

/** One question of the run, answered with buttons; the picture stays in view (section 5). */
function Question(props: {
  question: NonNullable<ActivePaint["question"]>;
  onAnswer: (answer: PaintAnswer) => void;
}) {
  const q = props.question;
  const [note, setNote] = useState("");
  if (q.kind === "plan") {
    const { plan, round } = q;
    return (
      <section class="question" aria-labelledby="question-title">
        <h2 id="question-title">
          {round.round === 1 ? "計画ができました" : `修正した計画です（第${round.round}版）`}
        </h2>
        <p>構図: {plan.composition}</p>
        {gazePlanLines(plan).map((line) => (
          <p key={line}>{line}</p>
        ))}
        <p>
          パレット:{" "}
          {plan.palette.map((c) => (
            <span key={c} class="swatch" style={{ background: c }} title={c}>
              {c}
            </span>
          ))}
        </p>
        <ol>
          {plan.layers.map((l) => (
            <li key={l.id}>
              {l.id}: {l.intent}
            </li>
          ))}
        </ol>
        <p>完成の条件:</p>
        <ul>
          {plan.doneWhen.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
        <div class="buttons">
          <Button kind="main" onClick={() => props.onAnswer({ verdict: "approve" })}>
            承認して描く
          </Button>
          <Button kind="danger" onClick={() => props.onAnswer({ verdict: "reject" })}>
            却下して終了
          </Button>
        </div>
        {round.revisionsLeft > 0 ? (
          <>
            <Field label={`直してほしい点（あと ${round.revisionsLeft} 回作り直せます）`}>
              <textarea value={note} onInput={(e) => setNote(e.currentTarget.value)} />
            </Field>
            <div class="buttons">
              <Button
                disabled={note.trim() === ""}
                onClick={() => props.onAnswer({ verdict: "revise", note })}
              >
                作り直しを依頼
              </Button>
            </div>
          </>
        ) : (
          <p class="meta">これ以上は作り直せません。</p>
        )}
      </section>
    );
  }
  if (q.kind === "change") {
    const { change } = q;
    return (
      <section class="question" aria-labelledby="question-title">
        <h2 id="question-title">反復 {change.iteration} で構図を大きく変えます</h2>
        <p>{change.reasons.join("、")}</p>
        <ul>
          {(
            change.requirements?.map(
              (r) => `${r.id}（${r.priority === "must" ? "必須" : "できれば"}）: ${r.statement}`,
            ) ?? change.fixes.map((f) => `${f.layer}: ${f.instruction}`)
          ).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <div class="buttons">
          <Button kind="main" onClick={() => props.onAnswer(true)}>
            続ける
          </Button>
          <Button kind="danger" onClick={() => props.onAnswer(false)}>
            ここで終了
          </Button>
        </div>
      </section>
    );
  }
  const v = q.question;
  return (
    <section class="question" aria-labelledby="question-title">
      <h2 id="question-title">
        {v.purpose === "revise" ? "次はどの版から描き直しますか" : "どの版を完成としますか"}
      </h2>
      <p>
        {versionName(v.iteration, "は、")}
        {versionName(v.base, "より悪くなったと Critic が判断しました。")}
      </p>
      <ul>
        {v.reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      <div class="buttons">
        {v.versions.map((it) => (
          <Button key={it.index} onClick={() => props.onAnswer(it.index)}>
            {versionName(it.index)}
            {it.score !== undefined ? `（${it.score} 点）` : ""}
            {it.index === v.iteration ? "・悪くなった版" : it.index === v.base ? "・元の版" : ""}
          </Button>
        ))}
        {v.planner === true && (
          <Button onClick={() => props.onAnswer(undefined)}>Planner に任せる</Button>
        )}
      </div>
    </section>
  );
}
