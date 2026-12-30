// The history: every run in runs/, with its painting. Runs in the browser.

import { useEffect, useState } from "preact/hooks";
import { THUMB } from "../image-size.ts";
import type { RunSummary } from "../runs.ts";
import { AgreementLine } from "./feedback.tsx";
import { smallUrl, usePolled } from "./load.ts";
import { filterRuns, lineageOf, modelsIn, stateLabel, usd } from "./model.ts";
import { BUSY_MS, IDLE_MS } from "./poll.ts";
import { runHref } from "./route.ts";
import { Badge, Check, Failed, Field, Loading, Title } from "./ui.tsx";

export function History() {
  const { value, error } = usePolled<{ runs: RunSummary[] }>("/api/runs", ({ runs }) =>
    runs.some((r) => r.running) ? BUSY_MS : IDLE_MS,
  );
  const runs = value?.runs ?? [];
  const [text, setText] = useState("");
  const [model, setModel] = useState("");
  const [state, setState] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    document.title = "履歴 - Gaka";
  }, []);
  const shown = filterRuns(runs, { text, model, state });
  const states = [...new Set(runs.flatMap((r) => (r.state === null ? [] : [r.state])))].sort();
  const toggle = (name: string) =>
    setPicked((p) => (p.includes(name) ? p.filter((x) => x !== name) : [...p, name].slice(-2)));
  return (
    <section aria-labelledby="history-title">
      <Title id="history-title">履歴</Title>
      <AgreementLine />
      <div class="filters">
        <Field label="お題">
          <input value={text} onInput={(e) => setText(e.currentTarget.value)} />
        </Field>
        <Field label="モデル">
          <select value={model} onChange={(e) => setModel(e.currentTarget.value)}>
            <option value="">すべて</option>
            {modelsIn(runs).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </Field>
        <Field label="終了状態">
          <select value={state} onChange={(e) => setState(e.currentTarget.value)}>
            <option value="">すべて</option>
            {states.map((s) => (
              <option key={s} value={s}>
                {stateLabel(s)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <p class="compare-line" aria-live="polite">
        {picked.length === 2 ? (
          <a href={`#/compare/${picked.map(encodeURIComponent).join("/")}`}>
            選んだ2件を並べて比較
          </a>
        ) : (
          `比べたい実行を2件選んでください（${picked.length}/2）`
        )}
      </p>
      {value === undefined &&
        (error === undefined ? <Loading /> : <Failed>履歴を読み込めません（{error}）</Failed>)}
      {value !== undefined && shown.length === 0 && (
        <p class="notice">該当する実行はありません。</p>
      )}
      <ul class="runs">
        {shown.map((r) => (
          <RunCard
            key={r.name}
            run={r}
            runs={runs}
            picked={picked.includes(r.name)}
            onPick={() => toggle(r.name)}
          />
        ))}
      </ul>
    </section>
  );
}

/** How a run stands. What the state is in words comes from the same labels everywhere. */
export function StateBadge({ run }: { run: RunSummary }) {
  const bad = run.state === "error" || run.state === "interrupted";
  return (
    <Badge {...(run.running ? { tone: "busy" as const } : bad ? { tone: "bad" as const } : {})}>
      {stateLabel(run.state)}
      {run.running ? "（実行中）" : ""}
    </Badge>
  );
}

function RunCard(props: {
  run: RunSummary;
  runs: RunSummary[];
  picked: boolean;
  onPick: () => void;
}) {
  const r = props.run;
  const { parent, children } = lineageOf(r.name, props.runs);
  const models =
    r.models === null
      ? "記録なし"
      : [r.models.planner, r.models.painter, r.models.critic]
          .filter((m) => m !== undefined)
          .join(" / ");
  return (
    <li class="run panel">
      <a href={runHref(r.name)} class="thumb">
        {r.image !== null ? (
          <img
            loading="lazy"
            // The time changes with every new picture, also in a folder that is painted in again.
            src={`${smallUrl(r.name, r.image, THUMB)}&v=${r.running ? r.iterations : r.updatedAt}`}
            alt={`${r.brief ?? r.name} の絵`}
            {...(r.imageSize ?? {})}
          />
        ) : (
          <span class="no-image">絵なし</span>
        )}
      </a>
      <div>
        <p class="brief">
          <a href={runHref(r.name)}>{r.brief ?? "お題の記録なし"}</a>
        </p>
        <p class="meta">
          <StateBadge run={r} /> {new Date(r.updatedAt).toLocaleString()}
        </p>
        <p class="meta">
          点数 {r.finalScore ?? "記録なし"}・費用の目安 {usd(r.spentUsd)}・モデル {models}
        </p>
        {parent !== null && (
          <p class="meta">
            分岐元: <a href={runHref(parent)}>{parent}</a>
          </p>
        )}
        {children.length > 0 && <p class="meta">この実行から分岐した実行: {children.length} 件</p>}
        {r.image !== null && (
          <p class="meta">
            <a href={`${runHref(r.name)}/export`}>書き出す</a>
          </p>
        )}
        <Check checked={props.picked} onChange={props.onPick}>
          比べる
        </Check>
      </div>
    </li>
  );
}
