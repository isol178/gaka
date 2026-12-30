// The run started from these pages: what it asks the person, and stopping it (docs/plans/web-ui.md,
// P3). Runs in the browser.

import { useState } from "preact/hooks";
import { gazePlanLines } from "../../labels.ts";
import { versionName } from "../../rewind.ts";
import type { PaintAnswer } from "../paint-protocol.ts";
import type { ActivePaint } from "../paint-runs.ts";
import { usePolled } from "./load.ts";
import { BUSY_MS } from "./poll.ts";
import { postPaint } from "./start.tsx";
import { Button, Field } from "./ui.tsx";

export type PaintState = { active: ActivePaint | null };

/** The run an atelier shows, as far as it was started from these pages. */
export interface PaintRun {
  /** Whether the server has said which run was started from the pages, if any. */
  known: boolean;
  mine: ActivePaint | undefined;
  /** What it asks the person now. */
  question: ActivePaint["question"];
  /** What came of the last answer or stop. */
  status: string;
  answer: (value: PaintAnswer) => Promise<void>;
  stop: (mode: "break" | "now") => Promise<void>;
}

export function usePaintRun(run: string): PaintRun {
  const { value } = usePolled<PaintState>("/api/paint", (p) =>
    p.active?.run === run && p.active.ended === undefined ? BUSY_MS : undefined,
  );
  const [status, setStatus] = useState("");
  /** The question answered last, hidden until the next poll shows the run has moved on. */
  const [answered, setAnswered] = useState<number | undefined>(undefined);
  const mine = value?.active?.run === run ? value.active : undefined;
  const asked = mine?.ended === undefined ? mine?.question : undefined;
  return {
    known: value !== undefined,
    mine,
    question: asked?.id === answered ? undefined : asked,
    status,
    answer: async (answer) => {
      setStatus("");
      setAnswered(asked?.id);
      const error = await postPaint("/api/paint/answer", {
        run,
        question: asked?.id,
        answer: answer ?? null,
      });
      if (error !== undefined) setAnswered(undefined);
      setStatus(error ?? "回答を送信しました");
    },
    stop: async (mode) => {
      const error = await postPaint("/api/paint/stop", { run, mode });
      setStatus(
        error ??
          (mode === "break"
            ? "実行中の呼び出しが終わったら、記録を保存して止まります"
            : "止めました"),
      );
    },
  };
}

/** The button that stops the run, with the two ways to do so behind it (D9 of web-ui.md). */
export function StopControl({ paint }: { paint: PaintRun }) {
  const [open, setOpen] = useState(false);
  const { mine } = paint;
  if (mine === undefined || mine.ended !== undefined) return null;
  const stop = (mode: "break" | "now") => {
    setOpen(false);
    void paint.stop(mode);
  };
  return (
    <>
      <Button aria-expanded={open} aria-controls="stop-ways" onClick={() => setOpen(!open)}>
        止める…
      </Button>
      <div id="stop-ways" class="stop-ways" hidden={!open}>
        <p>今すぐ止めても、送信済みの呼び出しには料金がかかることがあります。</p>
        <div class="buttons">
          <Button onClick={() => stop("break")} disabled={mine.stopping !== undefined}>
            区切りのよいところで止める
          </Button>
          <Button kind="danger" onClick={() => stop("now")} disabled={mine.stopping === "now"}>
            今すぐ止める
          </Button>
          <Button onClick={() => setOpen(false)}>キャンセル</Button>
        </div>
      </div>
    </>
  );
}

/** What the run needs from the person: an answer, or the command a workflow waits for. */
export function PaintPanel(props: {
  paint: PaintRun;
  /** The picture of a version, to choose by. */
  picture: (index: number) => string | undefined;
}) {
  const { mine, question, status, answer } = props.paint;
  if (mine === undefined) return null;
  if (mine.ended !== undefined)
    return mine.ended.error === undefined ? null : (
      <p class="paint-control panel warn">{mine.ended.error}</p>
    );
  const commands = mine.log.filter((l) => l.includes("/gaka-paint"));
  const said = status === "" && mine.stopping === "break" ? "区切りのよいところで止めます" : status;
  return (
    <div
      class="paint-control panel"
      hidden={commands.length === 0 && question === undefined && said === ""}
    >
      {commands.map((line) => (
        <p key={line}>
          {line.slice(0, line.indexOf("/gaka-paint"))}
          <code>{line.slice(line.indexOf("/gaka-paint"))}</code>
        </p>
      ))}
      {question !== undefined && (
        <Question key={question.id} question={question} onAnswer={answer} picture={props.picture} />
      )}
      <p class="meta" role="status">
        {said}
      </p>
    </div>
  );
}

/** One question of the run, answered with buttons. */
function Question(props: {
  question: NonNullable<ActivePaint["question"]>;
  onAnswer: (answer: PaintAnswer) => void;
  picture: (index: number) => string | undefined;
}) {
  const q = props.question;
  const [note, setNote] = useState("");
  if (q.kind === "plan") {
    const { plan, round } = q;
    return (
      <section class="question" aria-labelledby="question-title">
        <h2 id="question-title" tabIndex={-1}>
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
        <h2 id="question-title" tabIndex={-1}>
          反復 {change.iteration} で構図を大きく変えます
        </h2>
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
      <h2 id="question-title" tabIndex={-1}>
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
      <ul class="choices">
        {v.versions.map((it) => {
          const src = props.picture(it.index);
          return (
            <li key={it.index}>
              {src !== undefined && <img src={src} alt="" />}
              <Button onClick={() => props.onAnswer(it.index)}>
                {versionName(it.index)}
                {it.score !== undefined ? `（${it.score} 点）` : ""}
                {it.index === v.iteration
                  ? "・悪くなった版"
                  : it.index === v.base
                    ? "・元の版"
                    : ""}
              </Button>
            </li>
          );
        })}
      </ul>
      {v.planner === true && (
        <div class="buttons">
          <Button onClick={() => props.onAnswer(undefined)}>Planner に任せる</Button>
        </div>
      )}
    </section>
  );
}
