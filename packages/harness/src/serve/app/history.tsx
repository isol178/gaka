// The history: every run in runs/, with its painting. Runs in the browser.

import { useEffect, useState } from "preact/hooks";
import { CARD, THUMB } from "../image-size.ts";
import type { RunSummary } from "../runs.ts";
import { compareHref, type HistoryView, runHref } from "./address.ts";
import { AgreementLine } from "./feedback.tsx";
import { smallUrl, usePolled } from "./load.ts";
import { filterRuns, lineageOf, modelsIn, stateLabel, usd } from "./model.ts";
import { BUSY_MS, IDLE_MS } from "./poll.ts";
import { keepView, useScrollBack } from "./route.ts";
import {
  Badge,
  Button,
  ButtonLink,
  Check,
  Failed,
  Field,
  Loading,
  ratioOf,
  Title,
  wallSizes,
} from "./ui.tsx";

export function History(props: { view: HistoryView }) {
  const { value, error } = usePolled<{ runs: RunSummary[] }>(
    "/api/runs",
    ({ runs }) => (runs.some((r) => r.running) ? BUSY_MS : IDLE_MS),
    { keep: true },
  );
  const runs = value?.runs ?? [];
  const [view, setView] = useState(props.view);
  const { text, model, state, picked } = view;
  useEffect(() => {
    document.title = "履歴 - Gaka";
  }, []);
  useEffect(() => keepView(view), [view]);
  useScrollBack(value !== undefined);
  const change = (part: Partial<HistoryView>) => setView((v) => ({ ...v, ...part }));
  const shown = filterRuns(runs, view);
  const states = [...new Set(runs.flatMap((r) => (r.state === null ? [] : [r.state])))].sort();
  const filtered = text !== "" || model !== "" || state !== "";
  const toggle = (name: string) =>
    setView((v) => ({
      ...v,
      picked: v.picked.includes(name)
        ? v.picked.filter((x) => x !== name)
        : [...v.picked, name].slice(-2),
    }));
  const card = (r: RunSummary) => (
    <RunCard
      key={r.name}
      run={r}
      runs={runs}
      picked={picked.includes(r.name)}
      onPick={() => toggle(r.name)}
    />
  );
  return (
    <section aria-labelledby="history-title">
      <Title id="history-title">履歴</Title>
      <div class="filters">
        <Field label="お題">
          <input value={text} onInput={(e) => change({ text: e.currentTarget.value })} />
        </Field>
        <Field label="モデル">
          <select value={model} onChange={(e) => change({ model: e.currentTarget.value })}>
            <option value="">すべて</option>
            {/* One from the address may not be among them. */}
            {[...new Set([...modelsIn(runs), ...(model === "" ? [] : [model])])].map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </Field>
        <Field label="終了状態">
          <select value={state} onChange={(e) => change({ state: e.currentTarget.value })}>
            <option value="">すべて</option>
            {[...new Set([...states, ...(state === "" ? [] : [state])])].map((s) => (
              <option key={s} value={s}>
                {stateLabel(s)}
              </option>
            ))}
          </select>
        </Field>
        {filtered && (
          <Button onClick={() => change({ text: "", model: "", state: "" })}>絞り込みを消す</Button>
        )}
      </div>
      {value !== undefined && (
        <p class="meta" aria-live="polite">
          {filtered ? `${runs.length} 件のうち ${shown.length} 件` : `${runs.length} 件`}
        </p>
      )}
      <AgreementLine />
      {value === undefined &&
        (error === undefined ? <Loading /> : <Failed>履歴を読み込めません（{error}）</Failed>)}
      {value !== undefined && shown.length === 0 && (
        <p class="notice">該当する実行はありません。</p>
      )}
      {shown.some((r) => r.running) && (
        <ul class="now">{shown.filter((r) => r.running).map(card)}</ul>
      )}
      <ul class="wall">{shown.filter((r) => !r.running).map(card)}</ul>
      {picked.length > 0 && value !== undefined && (
        <Tray
          picked={picked}
          runs={runs}
          onRemove={toggle}
          onClear={() => change({ picked: [] })}
        />
      )}
    </section>
  );
}

/** The runs chosen to compare, at the lower edge of the window wherever the person is in the list. */
function Tray(props: {
  picked: string[];
  runs: RunSummary[];
  onRemove: (name: string) => void;
  onClear: () => void;
}) {
  return (
    <section class="tray" aria-label="比べる実行">
      <ul>
        {props.picked.map((name) => {
          const r = props.runs.find((x) => x.name === name);
          const brief = r?.brief ?? name;
          return (
            <li key={name}>
              {r !== undefined && r.image !== null && (
                <img src={smallUrl(name, r.image, THUMB)} alt="" {...(r.imageSize ?? {})} />
              )}
              <span class="brief">{brief}</span>
              <Button
                aria-label={`「${brief}」を比べるのをやめる`}
                onClick={() => props.onRemove(name)}
              >
                外す
              </Button>
            </li>
          );
        })}
      </ul>
      <p class="buttons" aria-live="polite">
        {props.picked.length === 2 ? (
          <>
            <ButtonLink kind="main" href={compareHref(props.picked)}>
              並べて比べる
            </ButtonLink>
            <Button onClick={props.onClear}>2件とも外す</Button>
          </>
        ) : (
          "もう1件選ぶと、並べて比べられます"
        )}
      </p>
    </section>
  );
}

/** How a run stands. What the state is in words comes from the same labels everywhere. */
export function StateBadge({ run, short = false }: { run: RunSummary; short?: boolean }) {
  const bad = run.state === "error" || run.state === "interrupted";
  return (
    <Badge {...(run.running ? { tone: "busy" as const } : bad ? { tone: "bad" as const } : {})}>
      {stateLabel(run.state)}
      {run.running && !short ? "（実行中）" : ""}
    </Badge>
  );
}

const TIME: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
};

/** A run by its painting. What its files do not say is left out here; the atelier says so (D8). */
function RunCard(props: {
  run: RunSummary;
  runs: RunSummary[];
  picked: boolean;
  onPick: () => void;
}) {
  const r = props.run;
  const { parent, children } = lineageOf(r.name, props.runs);
  const ratio = ratioOf(r.imageSize);
  const src = (size: typeof THUMB | typeof CARD) =>
    // The time changes with every new picture, also in a folder that is painted in again.
    `${smallUrl(r.name, r.image ?? "", size)}&v=${r.running ? r.iterations : r.updatedAt}`;
  const wide = (size: number) => Math.round(size * Math.min(1, ratio));
  const facts = [
    ...(r.finalScore !== null ? [`${r.finalScore} 点`] : []),
    ...(r.running && r.iterations !== null ? [`反復 ${r.iterations}`] : []),
    new Date(r.updatedAt).toLocaleString("ja-JP", TIME),
  ];
  const models =
    r.models === null
      ? []
      : [...new Set([r.models.planner, r.models.painter, r.models.critic])].filter(
          (m) => m !== undefined,
        );
  const small = [...(r.spentUsd !== null ? [usd(r.spentUsd)] : []), ...models];
  return (
    <li class="run" style={{ "--ratio": ratio.toFixed(4) }}>
      <a href={runHref(r.name)}>
        {r.image !== null ? (
          <img
            loading={r.running ? "eager" : "lazy"}
            src={src(r.running ? CARD : THUMB)}
            {...(r.running
              ? {}
              : {
                  srcset: `${src(THUMB)} ${wide(THUMB)}w, ${src(CARD)} ${wide(CARD)}w`,
                  sizes: wallSizes(ratio),
                })}
            alt=""
            {...(r.imageSize ?? {})}
          />
        ) : (
          <span class="no-image">{r.running ? "まだ絵がありません" : "絵なし"}</span>
        )}
        <h2 class="brief">{r.brief ?? "お題の記録なし"}</h2>
      </a>
      <div>
        <p>
          <StateBadge run={r} /> {facts.join("・")}
        </p>
        {small.length > 0 && <p class="meta">{small.join("・")}</p>}
        {(parent !== null || children.length > 0) && (
          <p class="meta">
            {parent !== null && <a href={runHref(parent)}>分岐元の実行</a>}
            {parent !== null && children.length > 0 && "・"}
            {children.length > 0 && `ここから分岐した実行 ${children.length} 件`}
          </p>
        )}
        <div class="buttons">
          <Check checked={props.picked} onChange={props.onPick}>
            比べる
          </Check>
          {r.image !== null && <a href={`${runHref(r.name)}/export`}>書き出す</a>}
        </div>
      </div>
    </li>
  );
}
