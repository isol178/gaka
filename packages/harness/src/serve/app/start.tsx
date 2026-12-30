// The page that starts a run (docs/plans/web-ui.md, P3). Runs in the browser.

import { useEffect, useState } from "preact/hooks";
import { versionName } from "../../rewind.ts";
import { CARD } from "../image-size.ts";
import type { ActivePaint, PaintSetupInfo, ProfileChoice } from "../paint-runs.ts";
import type { RunDetail, RunSummary } from "../runs.ts";
import { runHref } from "./address.ts";
import type { ExampleCard } from "./examples.tsx";
import { iterFile, once, postJson, smallUrl, usePolled } from "./load.ts";
import {
  type ChosenModels,
  estimateSpend,
  missingLines,
  needsBudget,
  profileNote,
  usd,
} from "./model.ts";
import type { PaintState } from "./paint.tsx";
import { BUSY_MS } from "./poll.ts";
import { Button, Check, Failed, Field, Loading, Title } from "./ui.tsx";

function ModelSelect(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  profiles: ProfileChoice[];
  extra?: { value: string; label: string }[];
}) {
  const chosen = props.profiles.find((p) => p.id === props.value);
  const note = `${props.label}-note`;
  return (
    <div>
      <Field label={props.label}>
        <select
          value={props.value}
          aria-describedby={note}
          onChange={(e) => props.onChange(e.currentTarget.value)}
        >
          {(props.extra ?? [{ value: "", label: "選んでください" }]).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
          {props.profiles.map((p) => (
            <option key={p.id} value={p.id} disabled={p.missing !== undefined}>
              {p.id}
            </option>
          ))}
        </select>
      </Field>
      <p id={note} class="meta">
        {chosen === undefined ? "" : profileNote(chosen)}
      </p>
    </div>
  );
}

const asNumber = (text: string) => (text.trim() === "" ? undefined : Number(text));

/**
 * はじめる: the brief, the model of each role, the iterations and the spending limit, with the
 * rest folded away (section 5). A version of an ended run can be the starting point instead.
 */
export function Start(props: { example?: string; from?: { run: string; iteration: number } }) {
  const { value: setup, error } = usePolled<PaintSetupInfo>("/api/paint/setup", once);
  const { value: history } = usePolled<{ runs: RunSummary[] }>("/api/runs", once);
  const { value: examples } = usePolled<{ examples: ExampleCard[] }>("/api/examples", once);
  const { value: paint } = usePolled<PaintState>("/api/paint", (p) =>
    p.active !== null && p.active.ended === undefined ? BUSY_MS : undefined,
  );
  const fromRun = props.from?.run;
  const { value: source } = usePolled<RunDetail | { missing: true }>(
    fromRun === undefined ? "/api/paint" : `/api/runs/${encodeURIComponent(fromRun)}`,
    once,
  );
  const [brief, setBrief] = useState("");
  const [note, setNote] = useState("");
  const [painter, setPainter] = useState("");
  const [critic, setCritic] = useState("");
  /** "" for the Painter's model, "none" for no Planner. */
  const [planner, setPlanner] = useState("");
  const [iterations, setIterations] = useState("5");
  const [budget, setBudget] = useState("");
  const [approvePlan, setApprovePlan] = useState(false);
  const [width, setWidth] = useState("1024");
  const [height, setHeight] = useState("768");
  const [seed, setSeed] = useState("42");
  const [condition, setCondition] = useState("B");
  const [targetScore, setTargetScore] = useState("");
  const [noStyle, setNoStyle] = useState(false);
  const [noCompare, setNoCompare] = useState(false);
  const [noComposition, setNoComposition] = useState(false);
  const [status, setStatus] = useState("");
  const [sending, setSending] = useState(false);
  useEffect(() => {
    document.title = "描き始める - Gaka";
  }, []);
  // An example fills in its brief, size and models once.
  const example = examples?.examples.find((e) => e.id === props.example);
  useEffect(() => {
    if (example === undefined) return;
    setBrief(example.brief);
    setWidth(String(example.canvas.width));
    setHeight(String(example.canvas.height));
    setPainter(example.models.painter);
    setCritic(example.models.critic);
    setPlanner(
      example.models.planner === undefined
        ? "none"
        : example.models.planner === example.models.painter
          ? ""
          : example.models.planner,
    );
  }, [example?.id]);

  if (setup === undefined) {
    return error === undefined ? (
      <Loading />
    ) : (
      <Failed>描き始める画面を開けません（{error}）</Failed>
    );
  }
  const byId = new Map(setup.profiles.map((p) => [p.id, p]));
  const missing = missingLines(setup.profiles);
  const workflow = (id: string) => byId.get(id)?.workflow === true;
  const branch = props.from;
  const sourceDetail =
    branch !== undefined && source !== undefined && "summary" in source ? source : undefined;
  const models: ChosenModels = {
    painter,
    critic,
    ...(planner === "none" ? {} : { planner: planner === "" ? painter : planner }),
  };
  const chosen = painter !== "" && critic !== "";
  const budgetNeeded = chosen && needsBudget(workflow, models);
  const n = Number(iterations);
  const estimate = chosen ? estimateSpend(history?.runs ?? [], models, n) : undefined;
  const active = paint?.active;
  const busy = active !== null && active !== undefined && active.ended === undefined;

  const start = async (e: Event) => {
    e.preventDefault();
    setSending(true);
    setStatus("");
    const body = {
      ...(branch !== undefined
        ? { from: branch, ...(note.trim() !== "" ? { note } : {}) }
        : { brief }),
      painter,
      critic,
      ...(planner === "none" ? { noPlanner: true } : planner !== "" ? { planner } : {}),
      iterations: asNumber(iterations),
      // A workflow's spend is not known, so a limit typed before switching to one is not sent.
      ...(budgetNeeded ? { budgetUsd: asNumber(budget) } : {}),
      approvePlan,
      width: asNumber(width),
      height: asNumber(height),
      seed: asNumber(seed),
      condition,
      targetScore: asNumber(targetScore),
      noStyle,
      noCompare,
      noComposition,
    };
    try {
      const res = await fetch("/api/paint", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const value = (await res.json()) as ActivePaint & { error?: string };
      if (!res.ok) {
        setStatus(value.error ?? `始められませんでした（${res.status}）`);
        return;
      }
      location.hash = runHref(value.run);
    } catch (err) {
      setStatus(`始められませんでした（${err instanceof Error ? err.message : String(err)}）`);
    } finally {
      setSending(false);
    }
  };

  return (
    <section class="start" aria-labelledby="start-title">
      <Title id="start-title">{branch === undefined ? "描き始める" : "この版から描き直す"}</Title>
      {busy && (
        <p class="warn" role="status">
          画面から始めた実行がまだ動いています（<a href={runHref(active.run)}>{active.run}</a>
          ）。同時に動かせるのは1件だけです。
        </p>
      )}
      <form onSubmit={start}>
        {branch === undefined ? (
          <Field label="お題">
            <textarea
              required
              value={brief}
              onInput={(e) => setBrief(e.currentTarget.value)}
              placeholder="例: 夜明けの静かな山の湖"
            />
            <span class="meta">
              <a href="#/examples">お題の作例</a>から選ぶこともできます。
            </span>
          </Field>
        ) : (
          <div class="source">
            <img
              src={smallUrl(branch.run, `${iterFile(branch.iteration)}.png`, CARD)}
              alt={`${versionName(branch.iteration)} の絵`}
            />
            <p>
              <a href={runHref(branch.run)}>{sourceDetail?.summary.brief ?? branch.run}</a> の
              {versionName(branch.iteration)}
              から描き直します。キャンバスと計画は元の実行のものを使います。
            </p>
            <Field label="最初の描き直しへの指示（任意。空なら Critic の指摘で直します）">
              <textarea value={note} onInput={(e) => setNote(e.currentTarget.value)} />
            </Field>
          </div>
        )}
        <fieldset>
          <legend>役割ごとのモデル</legend>
          <ModelSelect
            label="Painter"
            value={painter}
            onChange={setPainter}
            profiles={setup.profiles}
          />
          <ModelSelect
            label="Critic"
            value={critic}
            onChange={setCritic}
            profiles={setup.profiles}
          />
          <ModelSelect
            label="Planner"
            value={planner}
            onChange={setPlanner}
            profiles={setup.profiles}
            extra={[
              { value: "", label: "Painter と同じ" },
              { value: "none", label: "使わない" },
            ]}
          />
          {missing.length > 0 && (
            <details>
              <summary>選べないモデル</summary>
              <ul class="meta">
                {missing.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </details>
          )}
        </fieldset>
        <Field label="反復の上限">
          <input
            type="number"
            min="1"
            max="20"
            value={iterations}
            onInput={(e) => setIterations(e.currentTarget.value)}
          />
        </Field>
        <Field label="予算の上限（USD）">
          <input
            type="number"
            min="0.01"
            step="0.01"
            value={budget}
            disabled={chosen && !budgetNeeded}
            required={budgetNeeded}
            onInput={(e) => setBudget(e.currentTarget.value)}
          />
        </Field>
        {branch === undefined && planner !== "none" && (
          <Check checked={approvePlan} onChange={(e) => setApprovePlan(e.currentTarget.checked)}>
            計画を承認してから描く
          </Check>
        )}
        <details>
          <summary>詳細設定</summary>
          {branch === undefined && (
            <>
              <Field label="幅">
                <input
                  type="number"
                  min="64"
                  max="4096"
                  value={width}
                  onInput={(e) => setWidth(e.currentTarget.value)}
                />
              </Field>
              <Field label="高さ">
                <input
                  type="number"
                  min="64"
                  max="4096"
                  value={height}
                  onInput={(e) => setHeight(e.currentTarget.value)}
                />
              </Field>
              <Field label="シード">
                <input
                  type="number"
                  min="0"
                  value={seed}
                  onInput={(e) => setSeed(e.currentTarget.value)}
                />
              </Field>
            </>
          )}
          <Field label="観察条件">
            <select value={condition} onChange={(e) => setCondition(e.currentTarget.value)}>
              <option value="A">A: 毎回、絵の全体を見る</option>
              <option value="B">B: 縮小画像と数値を見る（標準）</option>
              <option value="C">C: B に加えて、変わった部分と注目する部分の拡大も見る</option>
            </select>
          </Field>
          <Field label="目標点（0〜10、空なら上限まで描く）">
            <input
              type="number"
              min="0"
              max="10"
              step="0.5"
              value={targetScore}
              onInput={(e) => setTargetScore(e.currentTarget.value)}
            />
          </Field>
          <Check checked={noStyle} onChange={(e) => setNoStyle(e.currentTarget.checked)}>
            画風メモ（GAKA.md）を使わない
          </Check>
          <Check checked={noCompare} onChange={(e) => setNoCompare(e.currentTarget.checked)}>
            前の版との比較をしない
          </Check>
          <Check
            checked={noComposition}
            onChange={(e) => setNoComposition(e.currentTarget.checked)}
          >
            構図の講評をしない
          </Check>
        </details>
        <div class="cost panel" aria-live="polite">
          {!chosen ? (
            <p class="meta">モデルを選ぶと、費用の目安を表示します。</p>
          ) : !budgetNeeded ? (
            <p>
              どの役割も Claude Code の workflow なので、API
              キーでの料金はかかりません。代わりにプランの使用量を使い、費用は記録しません。描き始めたら、アトリエに表示されるコマンドを
              Claude Code で実行してください。反復の上限に達すると止まります。
            </p>
          ) : (
            <>
              <p>
                {models.planner !== undefined ? `Planner ${models.planner}・` : ""}Painter {painter}
                ・Critic {critic}・予算の上限 {budget.trim() === "" ? "未入力" : `$${budget}`}
              </p>
              <p class="meta">
                {estimate === undefined
                  ? "同じモデルで描いた記録がないので、費用は見積もれません。"
                  : `同じモデルの過去 ${estimate.runs} 件から見ると、反復 ${n} 回でおよそ ${usd(estimate.usd)} です。`}
                予算の上限を超えそうになると、次の反復の前に止まります。
              </p>
            </>
          )}
          <p class="meta">
            ページを閉じても実行は続きます。gaka serve
            を終了すると、区切りのよいところで止まります。
          </p>
        </div>
        <Button type="submit" kind="main" disabled={sending || busy || !chosen}>
          描き始める
        </Button>
        <p role="status" class="warn">
          {status}
        </p>
      </form>
    </section>
  );
}

/** Sends an answer or a stop for the run started from these pages; resolves to an error, if any. */
export async function postPaint(path: string, body: unknown): Promise<string | undefined> {
  const r = await postJson(path, body);
  return r.ok ? undefined : (r.error ?? "送信できませんでした");
}
