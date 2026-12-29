// The pages of gaka serve (docs/plans/web-ui.md, P2): the history of runs, and the atelier of one
// run with the three roles, what they handed on and what they used. Runs in the browser.

import type { Painting } from "@gaka/dsl";
import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import type { Example } from "../../examples.ts";
import { EXAMPLE_CATEGORIES, paintCommand } from "../../examples-plan.ts";
import { ExportError, exportSize, type ImageFormat } from "../../export-plan.ts";
import { COMPARISON_LABEL } from "../../labels.ts";
import type { PersonNote } from "../../notes.ts";
import { canRewind } from "../../rewind.ts";
import type { IterationRecord } from "../../session.ts";
import type { Role } from "../../usage.ts";
import { versionLabel } from "../../version.ts";
import type { ExportInfo } from "../export-route.ts";
import type { FeedbackSummary, RunFeedback } from "../feedback-route.ts";
import type { RunDetail, RunSummary } from "../runs.ts";
import {
  activeRole,
  agreementLine,
  type BlindPair,
  filterRuns,
  lineageOf,
  modelsIn,
  nextPair,
  ROLE_NAMES,
  ROLE_WORK,
  type RoleMessage,
  roleMessages,
  stateLabel,
  type usageByRole,
  usageOf,
  usd,
  versionsOf,
} from "./model.ts";

const POLL_MS = 1000;

const iterFile = (index: number) => `iter-${String(index).padStart(2, "0")}`;
const fileUrl = (run: string, file: string) =>
  `/runs/${encodeURIComponent(run)}/${encodeURIComponent(file)}`;

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    // The server says why in { error } where it can; else the status is all there is.
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    throw new Error(typeof body.error === "string" ? body.error : `${res.status}`);
  }
  return (await res.json()) as T;
}

/** The page the address asks for. */
type Route =
  | { page: "history" }
  | { page: "atelier"; run: string; exporting: boolean }
  | { page: "compare"; runs: [string, string] }
  | { page: "examples" };

function routeOf(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  if (parts[0] === "runs" && parts[1])
    return { page: "atelier", run: parts[1], exporting: parts[2] === "export" };
  if (parts[0] === "examples") return { page: "examples" };
  if (parts[0] === "compare" && parts[1] && parts[2])
    return { page: "compare", runs: [parts[1], parts[2]] };
  return { page: "history" };
}

const runHref = (name: string) => `#/runs/${encodeURIComponent(name)}`;

function useRoute(): Route {
  const [route, setRoute] = useState(() => routeOf(location.hash));
  useEffect(() => {
    const onChange = () => setRoute(routeOf(location.hash));
    addEventListener("hashchange", onChange);
    return () => removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

/** Polls a URL while `again` says so; the last good value stays when a poll fails. */
function usePolled<T>(url: string, again: (value: T) => boolean): { value?: T; error?: string } {
  const [state, setState] = useState<{ value?: T; error?: string }>({});
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const value = await getJson<T>(url);
        if (stop) return;
        setState({ value });
        if (again(value)) timer = setTimeout(tick, POLL_MS);
      } catch (err) {
        if (stop) return;
        setState((s) => ({ ...s, error: err instanceof Error ? err.message : String(err) }));
        timer = setTimeout(tick, POLL_MS * 3);
      }
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [url]);
  return state;
}

function App() {
  const route = useRoute();
  return (
    <>
      <header class="top">
        <a href="#/" class="home">
          Gaka
        </a>
        <a href="#/examples">お題の作例</a>
        <span class="local">この PC の中だけで動いています</span>
        <UiFeedbackForm />
      </header>
      <main>
        {route.page === "atelier" && (
          <Atelier key={route.run} run={route.run} exporting={route.exporting} />
        )}
        {route.page === "compare" && <Compare runs={route.runs} />}
        {route.page === "history" && <History />}
        {route.page === "examples" && <Examples />}
      </main>
    </>
  );
}

// ---- History ----

function History() {
  const { value, error } = usePolled<{ runs: RunSummary[] }>("/api/runs", () => true);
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
      <h1 id="history-title">履歴</h1>
      <AgreementLine />
      <div class="filters">
        <label>
          お題
          <input value={text} onInput={(e) => setText(e.currentTarget.value)} />
        </label>
        <label>
          モデル
          <select value={model} onChange={(e) => setModel(e.currentTarget.value)}>
            <option value="">すべて</option>
            {modelsIn(runs).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label>
          終わり方
          <select value={state} onChange={(e) => setState(e.currentTarget.value)}>
            <option value="">すべて</option>
            {states.map((s) => (
              <option key={s} value={s}>
                {stateLabel(s)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p class="compare-line" aria-live="polite">
        {picked.length === 2 ? (
          <a href={`#/compare/${picked.map(encodeURIComponent).join("/")}`}>
            選んだ2件を並べて比べる
          </a>
        ) : (
          `比べたい実行を2件選んでください（${picked.length}/2）`
        )}
      </p>
      {error !== undefined && value === undefined && (
        <p role="alert">履歴を読めません（{error}）</p>
      )}
      {value !== undefined && shown.length === 0 && <p>該当する実行はありません。</p>}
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
    <li class="run">
      <a href={runHref(r.name)} class="thumb">
        {r.image !== null ? (
          <img src={fileUrl(r.name, r.image)} alt={`${r.brief ?? r.name} の絵`} loading="lazy" />
        ) : (
          <span class="no-image">絵なし</span>
        )}
      </a>
      <div>
        <p class="brief">
          <a href={runHref(r.name)}>{r.brief ?? "お題の記録なし"}</a>
        </p>
        <p class="meta">
          {new Date(r.updatedAt).toLocaleString()}・{stateLabel(r.state)}
          {r.running ? "（実行中）" : ""}
        </p>
        <p class="meta">
          点数 {r.finalScore ?? "記録なし"}・費用の目安 {usd(r.spentUsd)}・モデル {models}
        </p>
        {parent !== null && (
          <p class="meta">
            分岐元: <a href={runHref(parent)}>{parent}</a>
          </p>
        )}
        {children.length > 0 && <p class="meta">ここから分かれた実行: {children.length} 件</p>}
        {r.image !== null && (
          <p class="meta">
            <a href={`${runHref(r.name)}/export`}>書き出す</a>
          </p>
        )}
        <label class="pick">
          <input type="checkbox" checked={props.picked} onChange={props.onPick} />
          比べる
        </label>
      </div>
    </li>
  );
}

function Compare(props: { runs: [string, string] }) {
  useEffect(() => {
    document.title = "比較 - Gaka";
  }, []);
  return (
    <section aria-labelledby="compare-title">
      <h1 id="compare-title">2件を比べる</h1>
      <div class="side-by-side">
        {props.runs.map((name) => (
          <CompareColumn key={name} name={name} />
        ))}
      </div>
    </section>
  );
}

function CompareColumn({ name }: { name: string }) {
  const { value, error } = usePolled<RunDetail>(
    `/api/runs/${encodeURIComponent(name)}`,
    (d) => d.summary.running,
  );
  if (value === undefined) return <p>{error === undefined ? "読み込んでいます" : "読めません"}</p>;
  const s = value.summary;
  return (
    <article>
      <h2>
        <a href={runHref(name)}>{s.brief ?? name}</a>
      </h2>
      {s.image !== null && (
        <img class="large" src={fileUrl(name, s.image)} alt={`${s.brief ?? name} の絵`} />
      )}
      <p class="meta">
        {stateLabel(s.state)}・点数 {s.finalScore ?? "記録なし"}・反復 {s.iterations ?? "記録なし"}
        ・費用の目安 {usd(s.spentUsd)}
      </p>
    </article>
  );
}

// ---- Atelier ----

/**
 * The iteration files of a run that has no record of them yet. A file that cannot be read (it
 * may be half written) is tried again a little later; the ones read meanwhile are shown.
 */
function useIterationFiles(detail: RunDetail | undefined): IterationRecord[] {
  const [loaded, setLoaded] = useState<IterationRecord[]>([]);
  const [attempt, setAttempt] = useState(0);
  const name = detail?.summary.name;
  const wanted = (detail?.files ?? []).filter((f) => /^iter-\d{2}\.json$/.test(f));
  // A new run in the same folder writes files of the same names, so they are read again.
  const key = `${detail?.progress?.runId ?? ""}|${wanted.join(",")}`;
  useEffect(() => {
    if (name === undefined || detail?.record?.iterations.length === wanted.length) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void Promise.allSettled(wanted.map((f) => getJson<IterationRecord>(fileUrl(name, f)))).then(
      (results) => {
        if (stop) return;
        const read = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
        setLoaded(read.sort((a, b) => a.index - b.index));
        if (read.length < results.length)
          timer = setTimeout(() => setAttempt((n) => n + 1), POLL_MS);
      },
    );
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [name, key, attempt]);
  return loaded;
}

/**
 * The painting a branched run starts from, read from the earlier run when the history has it.
 * Undefined for a run that did not branch, null when that painting cannot be read.
 */
function useOrigin(detail: RunDetail | undefined, parentName: string | null) {
  const parent = detail?.summary.parent ?? null;
  const [origin, setOrigin] = useState<Painting | null | undefined>(undefined);
  useEffect(() => {
    if (parent === null) return setOrigin(undefined);
    // Version 0 of the earlier run is not in its files either.
    if (parentName === null || parent.iteration === 0) return setOrigin(null);
    let stop = false;
    getJson<IterationRecord>(fileUrl(parentName, `${iterFile(parent.iteration)}.json`))
      .then((it) => !stop && setOrigin(it.painting))
      .catch(() => !stop && setOrigin(null));
    return () => {
      stop = true;
    };
  }, [parentName, parent?.iteration]);
  return parent === null ? undefined : origin === undefined ? null : origin;
}

function Atelier({ run, exporting }: { run: string; exporting: boolean }) {
  const { value: detail, error } = usePolled<RunDetail>(
    `/api/runs/${encodeURIComponent(run)}`,
    (d) => d.summary.running,
  );
  const files = useIterationFiles(detail);
  const { value: history } = usePolled<{ runs: RunSummary[] }>("/api/runs", () => false);
  const lineage = lineageOf(run, history?.runs ?? []);
  const origin = useOrigin(detail, lineage.parent);
  const [role, setRole] = useState<Role | undefined>(undefined);
  const [shown, setShown] = useState<number | undefined>(undefined);
  // While a person compares two versions blind, nothing else on the page names or scores them.
  const [blind, setBlind] = useState(false);
  const s = detail?.summary;
  useEffect(() => {
    if (s !== undefined) document.title = `${stateLabel(s.state)}・${s.brief ?? run} - Gaka`;
  }, [s?.state, s?.brief]);
  const versions = detail === undefined ? [] : versionsOf(detail, files);
  // While it runs, the plan and the requirements being worked on are only in progress.json.
  const plan = detail?.record?.plan ?? detail?.progress?.plan;
  const pending = detail?.summary.running ? detail.progress?.requirements : undefined;
  const messages = useMemo(
    () =>
      roleMessages(plan, versions, {
        ...(origin !== undefined ? { origin } : {}),
        ...(pending !== undefined ? { pending } : {}),
      }),
    [plan, versions.length, versions.at(-1)?.index, origin, pending?.iteration],
  );
  if (detail === undefined || s === undefined) {
    return error === undefined ? (
      <p>読み込んでいます</p>
    ) : (
      <p role="alert">この実行を開けません（{error}）</p>
    );
  }
  const progress = detail.progress;
  const working = s.running ? activeRole(progress?.phase) : undefined;
  // Waiting for the person on the terminal to pick the finished version: no more notes go in.
  const painting = s.running && progress?.phase !== "choosing_final";
  const hasPlanner = (detail.record?.models ?? progress?.models)?.planner !== undefined;
  const usage = usageOf(detail);
  const picture =
    shown !== undefined
      ? fileUrl(run, `${iterFile(shown)}.png`)
      : s.running && detail.files.includes("latest.png")
        ? `${fileUrl(run, "latest.png")}?v=${progress?.iteration ?? 0}-${progress?.phase ?? ""}`
        : s.image !== null
          ? fileUrl(run, s.image)
          : undefined;
  const maxIterations = progress?.maxIterations;
  return (
    <section class="atelier" aria-labelledby="atelier-title">
      <div class="status">
        <h1 id="atelier-title">{s.brief ?? "お題の記録なし"}</h1>
        <p aria-live="polite">
          {stateLabel(s.state)}・反復 {s.iterations ?? "記録なし"}
          {maxIterations !== undefined ? `/${maxIterations}` : ""}・費用の目安 {usd(s.spentUsd)}
          {s.budgetUsd !== null ? ` / 予算 $${s.budgetUsd}` : ""}
        </p>
        {detail.record?.gaka !== undefined && !s.running && (
          <p class="meta">Gaka {versionLabel(detail.record.gaka)}</p>
        )}
        {lineage.parent !== null && (
          <p class="meta">
            分岐元: <a href={runHref(lineage.parent)}>{lineage.parent}</a>
          </p>
        )}
      </div>
      {blind && <p class="meta">比べ終わるまで、絵、版の並び、講評、点数は隠しています。</p>}
      <figure class="picture" hidden={blind}>
        {picture !== undefined ? (
          <img
            src={picture}
            alt={shown !== undefined ? `反復 ${shown} の絵` : "いちばん新しい絵"}
          />
        ) : (
          <p>まだ絵がありません</p>
        )}
        <figcaption>
          {shown !== undefined ? `反復 ${shown}` : s.running ? "いま描いている絵" : "完成とした絵"}
        </figcaption>
      </figure>
      <div class="roles" hidden={blind}>
        <RoleDiagram working={working} hasPlanner={hasPlanner} selected={role} onSelect={setRole} />
        <UsageTable usage={usage.filter((u) => role === undefined || u.role === role)} />
        <Messages messages={messages.filter((m) => role === undefined || m.role === role)} />
      </div>
      {!blind && (
        <Versions
          run={run}
          versions={versions}
          shown={shown}
          onShow={setShown}
          rewind={painting && progress !== null && canRewind(progress) ? progress.runId : undefined}
        />
      )}
      {painting && <NoteForm run={run} used={progress?.notesUsed ?? []} />}
      {!s.running && versions.length > 0 && (
        <FeedbackPanel run={run} versions={versions} onBlind={setBlind} />
      )}
      {!blind && versions.length > 0 && (
        <ExportPanel
          run={run}
          version={shown ?? detail.record?.finalIteration ?? versions.at(-1)?.index ?? 1}
          open={exporting}
        />
      )}
    </section>
  );
}

function RoleDiagram(props: {
  working: Role | undefined;
  hasPlanner: boolean;
  selected: Role | undefined;
  onSelect: (role: Role | undefined) => void;
}) {
  const roles: Role[] = props.hasPlanner ? ["planner", "painter", "critic"] : ["painter", "critic"];
  const node = (role: Role) => (
    <button
      type="button"
      key={role}
      class={`role${props.working === role ? " working" : ""}`}
      aria-pressed={props.selected === role}
      onClick={() => props.onSelect(props.selected === role ? undefined : role)}
    >
      <strong>{ROLE_NAMES[role]}</strong>
      <span>{ROLE_WORK[role]}</span>
      <span class="state">{props.working === role ? "作業中" : "待機"}</span>
    </button>
  );
  return (
    <div class="diagram">
      <h2>3つの役</h2>
      <ol class="cycle" aria-label="役の受け渡しの順">
        {roles.map((r) => (
          <li key={r}>{node(r)}</li>
        ))}
      </ol>
      <p class="meta">
        {props.hasPlanner
          ? "Planner → Painter → Critic → Planner の順に受け渡します。"
          : "Planner なし: Critic の指摘が Painter に直接渡ります。"}
        役を押すと、その役の発言と使用量だけを表示します。
      </p>
    </div>
  );
}

function UsageTable({ usage }: { usage: ReturnType<typeof usageByRole> }) {
  if (usage.length === 0) return <p class="meta">使用量の記録がありません。</p>;
  return (
    <table class="usage">
      <caption>トークンと費用（呼び出しが終わるたびに更新。費用は記録できた分の目安）</caption>
      <thead>
        <tr>
          <th scope="col">役</th>
          <th scope="col">モデル</th>
          <th scope="col">呼び出し</th>
          <th scope="col">入力</th>
          <th scope="col">出力</th>
          <th scope="col">費用の目安</th>
        </tr>
      </thead>
      <tbody>
        {usage.map((u) => (
          <tr key={u.role}>
            <th scope="row">{ROLE_NAMES[u.role]}</th>
            <td>{u.model ?? "記録なし"}</td>
            <td>{u.calls ?? "記録なし"}</td>
            <td>{u.inputTokens ?? "記録なし"}</td>
            <td>{u.outputTokens ?? "記録なし"}</td>
            <td>{usd(u.costUsd)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Messages({ messages }: { messages: RoleMessage[] }) {
  if (messages.length === 0) return <p class="meta">まだ発言はありません。</p>;
  return (
    <ol class="messages">
      {messages.map((m) => (
        <li key={`${m.role}-${m.iteration ?? 0}-${m.title}`} class={`message ${m.role}`}>
          <p class="who">
            {ROLE_NAMES[m.role]}・{m.title}
          </p>
          <ul>
            {m.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

function Versions(props: {
  run: string;
  versions: IterationRecord[];
  shown: number | undefined;
  onShow: (index: number | undefined) => void;
  /** The run id to send with a rewind, while one can still be asked for. */
  rewind: string | undefined;
}) {
  const [status, setStatus] = useState("");
  if (props.versions.length === 0) return null;
  const back = async (base: number) => {
    setStatus(await postNote(props.run, { base, run: props.rewind }));
  };
  return (
    <div class="versions">
      <h2>版の並び</h2>
      <ol>
        {props.versions.map((it) => (
          <li key={it.index}>
            <button
              type="button"
              class="version"
              aria-pressed={props.shown === it.index}
              onClick={() => props.onShow(props.shown === it.index ? undefined : it.index)}
            >
              <img src={fileUrl(props.run, `${iterFile(it.index)}.png`)} alt="" />
              <span>
                反復 {it.index}・{it.critique.score} 点
                {it.comparison !== undefined ? `・${COMPARISON_LABEL[it.comparison.verdict]}` : ""}
              </span>
            </button>
            {props.rewind !== undefined && (
              <button type="button" onClick={() => back(it.index)}>
                この版から描き直す
              </button>
            )}
          </li>
        ))}
      </ol>
      <p aria-live="polite" class="meta">
        {status}
      </p>
    </div>
  );
}

async function postNote(run: string, body: Record<string, unknown>): Promise<string> {
  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(run)}/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return "送りました。次の描き直しで使います";
    const { error } = (await res.json()) as { error?: string };
    return error ?? `送れませんでした（${res.status}）`;
  } catch (err) {
    return `送れませんでした（${err instanceof Error ? err.message : String(err)}）`;
  }
}

function NoteForm({ run, used }: { run: string; used: PersonNote[] }) {
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");
  return (
    <form
      class="note"
      onSubmit={async (e) => {
        e.preventDefault();
        if (text.trim() === "") return;
        const result = await postNote(run, { text });
        setStatus(result);
        if (result.startsWith("送りました")) setText("");
      }}
    >
      <label>
        次の描き直しへの指示
        <input
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
          placeholder="例: 空をもっと暗く"
        />
      </label>
      <button type="submit">送る</button>
      <p aria-live="polite" class="meta">
        {status}
      </p>
      {used.length > 0 && (
        <ul class="meta">
          {used.flatMap((n) => (n.text === undefined ? [] : [<li key={n.at}>{n.text}</li>]))}
        </ul>
      )}
    </form>
  );
}

// ---- Export (P7) ----

const FORMAT_NOTE: Record<ImageFormat, string> = {
  png: "保存や加工に。画質は落ちません。JPEG より大きなファイルになります",
  jpeg: "共有や投稿に。ファイルが小さく、細かい筆致はわずかに崩れます。背景は透過できません",
  svg: "ベクター編集ソフトでの加工に。数 MB になることがあります",
};

/**
 * The layer offered to leave out when the background goes clear: the bottom one, unless it is the
 * only one. Which layer is the background is for the person (D25).
 */
function firstOmit(layers: string[]): string[] {
  return layers.length > 1 && layers[0] !== undefined ? [layers[0]] : [];
}

function ExportPanel(props: { run: string; version: number; open: boolean }) {
  const [format, setFormat] = useState<ImageFormat>("png");
  const [mode, setMode] = useState<"scale" | "width" | "height">("scale");
  const [scale, setScale] = useState(1);
  const [pixels, setPixels] = useState("");
  const [quality, setQuality] = useState("92");
  const [transparent, setTransparent] = useState(false);
  const [omit, setOmit] = useState<string[]>([]);
  const [open, setOpen] = useState(props.open);
  const [info, setInfo] = useState<ExportInfo | undefined>(undefined);
  const [infoError, setInfoError] = useState<string | undefined>(undefined);
  const base = `/api/runs/${encodeURIComponent(props.run)}/versions/${props.version}`;
  const omitQuery = omit.map((l) => `omit=${encodeURIComponent(l)}`).join("&");
  useEffect(() => {
    let stop = false;
    getJson<ExportInfo>(`${base}/export-info?${omitQuery}`)
      .then((i) => {
        if (stop) return;
        setInfo(i);
        setInfoError(undefined);
      })
      .catch((err: unknown) => {
        if (!stop) setInfoError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      stop = true;
    };
  }, [base, omitQuery]);
  // Another version may lack a layer that was left out: keep only those it has.
  const layers = info?.layers.join("\n");
  useEffect(() => {
    if (info === undefined) return;
    setOmit((o) => {
      const kept = o.filter((l) => info.layers.includes(l));
      if (kept.length === o.length) return o;
      return kept.length === 0 && transparent ? firstOmit(info.layers) : kept;
    });
  }, [layers]);
  if (info === undefined) {
    return infoError === undefined ? null : (
      <p class="meta export">
        反復 {props.version} は書き出せません（{infoError}）
      </p>
    );
  }
  const q = Number(quality);
  const problems = [
    ...(format === "jpeg" && transparent ? ["JPEG は背景を透過できません"] : []),
    ...(transparent && omit.length >= info.layers.length ? ["すべてのレイヤーは外せません"] : []),
    ...(format === "jpeg" && !(Number.isInteger(q) && q >= 1 && q <= 100)
      ? ["画質は 1 から 100 の整数で指定してください"]
      : []),
  ];
  let size: { width: number; height: number } | undefined;
  let sizeError = "";
  try {
    const n = Number(pixels);
    size = exportSize(
      info.canvas,
      mode === "scale" ? { scale } : mode === "width" ? { width: n } : { height: n },
    );
  } catch (err) {
    sizeError = err instanceof ExportError ? err.message : String(err);
  }
  const query = new URLSearchParams({ format });
  if (mode === "scale") query.set("scale", String(scale));
  else query.set(mode, pixels);
  if (format === "jpeg") query.set("quality", quality);
  if (transparent) {
    query.set("transparent", "1");
    for (const l of omit) query.append("omit", l);
  }
  const ready = size !== undefined && problems.length === 0;
  const toggleTransparent = (on: boolean) => {
    setTransparent(on);
    setOmit(on && omit.length === 0 ? firstOmit(info.layers) : []);
    if (on && format === "jpeg") setFormat("png");
  };
  return (
    <details
      class="export"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>反復 {props.version} を書き出す</summary>
      <fieldset>
        <legend>形式</legend>
        {info.formats.map((f) => (
          <label key={f}>
            <input
              type="radio"
              name="format"
              value={f}
              checked={format === f}
              disabled={f === "jpeg" && transparent}
              onChange={() => setFormat(f)}
            />
            {f.toUpperCase()}
          </label>
        ))}
        <p class="meta">{FORMAT_NOTE[format]}</p>
      </fieldset>
      <fieldset>
        <legend>大きさ</legend>
        <label>
          決め方
          <select
            value={mode}
            onChange={(e) => setMode(e.currentTarget.value as "scale" | "width" | "height")}
          >
            <option value="scale">倍率</option>
            <option value="width">幅（px）</option>
            <option value="height">高さ（px）</option>
          </select>
        </label>
        {mode === "scale" ? (
          <label>
            倍率
            <select value={scale} onChange={(e) => setScale(Number(e.currentTarget.value))}>
              {info.scales.map((k) => (
                <option
                  key={k}
                  value={k}
                  disabled={Math.max(info.canvas.width, info.canvas.height) * k > info.maxLongSide}
                >
                  {k} 倍
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            {mode === "width" ? "幅" : "高さ"}
            <input
              inputMode="numeric"
              value={pixels}
              onInput={(e) => setPixels(e.currentTarget.value)}
            />
          </label>
        )}
        <p class="meta" aria-live="polite">
          {size !== undefined
            ? `できあがる大きさ: ${size.width}×${size.height}px（長い辺は ${info.maxLongSide}px まで）`
            : sizeError}
        </p>
      </fieldset>
      {format === "jpeg" && (
        <label>
          画質（1〜100）
          <input
            type="number"
            min={1}
            max={100}
            value={quality}
            onInput={(e) => setQuality(e.currentTarget.value)}
          />
        </label>
      )}
      {format !== "jpeg" && (
        <fieldset>
          <legend>背景</legend>
          <label>
            <input
              type="checkbox"
              checked={transparent}
              onChange={(e) => toggleTransparent(e.currentTarget.checked)}
            />
            背景を透過する
          </label>
          {transparent && (
            <>
              <p class="meta">
                外すレイヤーを選んでください。半透明の筆は下の色が透けなくなるので、見え方が変わることがあります。
              </p>
              {info.layers.map((l) => (
                <label key={l}>
                  <input
                    type="checkbox"
                    checked={omit.includes(l)}
                    onChange={(e) =>
                      setOmit((o) =>
                        e.currentTarget.checked ? [...o, l] : o.filter((x) => x !== l),
                      )
                    }
                  />
                  {l} を外す
                </label>
              ))}
            </>
          )}
        </fieldset>
      )}
      {format === "svg" && info.svgLosses.length > 0 && (
        <ul class="warn">
          {info.svgLosses.map((w) => (
            <li key={w}>SVG では、{w}</li>
          ))}
        </ul>
      )}
      {/* Only while open: each picture is drawn in a child process. */}
      {open && ready && (
        <figure class={transparent ? "preview checker" : "preview"}>
          <img src={`${base}/preview?${query.toString()}`} alt="書き出す絵の縮小表示" />
          <figcaption>選んだ大きさで描いてから縮めた表示</figcaption>
        </figure>
      )}
      {ready ? (
        <a class="download" href={`${base}/export?${query.toString()}`} download>
          書き出す
        </a>
      ) : (
        <ul class="warn" aria-live="polite">
          {(size === undefined ? [sizeError] : problems).map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </details>
  );
}

// ---- Feedback (P5) ----

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: error ?? `${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const RATING_LABEL = { good: "良い", bad: "悪い" } as const;

function AgreementLine() {
  const { value } = usePolled<FeedbackSummary>("/api/feedback", () => false);
  if (value === undefined) return null;
  return (
    <p class="meta">
      {agreementLine(value.agreement)}（評価 {value.ratings} 件、版の好み {value.preferences} 件）
    </p>
  );
}

/** Good or bad, with a word, for the run or a version; and a blind choice between two versions. */
function FeedbackPanel({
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
      .catch((err: unknown) => !stop && setStatus(`評価を読めません（${String(err)}）`));
    return () => {
      stop = true;
    };
  }, [url, round]);
  const send = async (body: Record<string, unknown>, done: string) => {
    const r = await postJson(url, body);
    setStatus(r.ok ? done : `残せませんでした（${r.error}）`);
    if (r.ok) setRound((n) => n + 1);
    return r.ok;
  };
  const version = target === "run" ? null : Number(target);
  const current = data?.ratings.find((r) => r.version === version);
  const rate = async (rating: "good" | "bad") => {
    if (await send({ kind: "rating", version, rating, note }, "評価を残しました")) setNote("");
  };
  const name = (v: number | null) => (v === null ? "この実行" : `反復 ${v}`);
  return (
    <section class="feedback" aria-labelledby="feedback-title">
      <h2 id="feedback-title">評価</h2>
      <p class="meta">
        どれも任意です。この PC の実行のフォルダに残すだけで、モデルには渡しません。
      </p>
      <label>
        対象
        <select value={target} onChange={(e) => setTarget(e.currentTarget.value)}>
          <option value="run">この実行</option>
          {(data?.versions ?? versions.map((v) => v.index)).map((v) => (
            <option key={v} value={String(v)}>
              反復 {v}
            </option>
          ))}
        </select>
      </label>
      <label>
        ひとこと（任意）
        <input value={note} maxLength={1000} onInput={(e) => setNote(e.currentTarget.value)} />
      </label>
      <div class="buttons">
        <button type="button" onClick={() => rate("good")}>
          良い
        </button>
        <button type="button" onClick={() => rate("bad")}>
          悪い
        </button>
      </div>
      {current !== undefined && (
        <p>
          {name(current.version)}のいまの評価: {RATING_LABEL[current.rating]}
          {current.note !== undefined ? `（${current.note}）` : ""}{" "}
          <button
            type="button"
            onClick={() => send({ kind: "withdraw", target: current.id }, "評価を取り消しました")}
          >
            取り消す
          </button>
        </p>
      )}
      {data !== undefined && data.skipped > 0 && (
        <p class="warn">読めない行が {data.skipped} 行あったので、飛ばしました。</p>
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
        <button type="button" onClick={start}>
          比べ始める
        </button>
      </div>
    );
  }
  if (pair === undefined) {
    return <p class="meta">比べていない組は、もうありません。</p>;
  }
  const pick = async (picked: number | null) => {
    const ok = await props.onSend(
      { kind: "preference", versions: [pair.left, pair.right], picked },
      "好みを残しました",
    );
    if (ok) setChosen(picked);
  };
  const image = (v: number, side: string) => (
    <img src={fileUrl(props.run, `${iterFile(v)}.png`)} alt={`${side}の版`} />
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
          <button type="button" onClick={() => setStarted(false)}>
            やめる
          </button>
          <button type="button" onClick={() => pick(pair.left)}>
            左が好き
          </button>
          <button type="button" onClick={() => pick(pair.right)}>
            右が好き
          </button>
          <button type="button" onClick={() => pick(null)}>
            決められない
          </button>
        </div>
      ) : (
        <>
          <p>
            {pair.critic === undefined
              ? "この2つは、Critic が直接は比べていません。"
              : pair.critic.picked === null
                ? `Critic はこの2つを比べて、どちらとも選びませんでした（${pair.critic.verdict}）。`
                : pair.critic.picked === chosen
                  ? `Critic も同じ版を選んでいました（反復 ${pair.critic.picked}、${pair.critic.verdict}）。`
                  : `Critic は反復 ${pair.critic.picked} を選んでいました（${pair.critic.verdict}）。`}
          </p>
          <button type="button" onClick={start}>
            次の組を比べる
          </button>
        </>
      )}
    </div>
  );
}

/** What a person thinks of these pages, kept apart from the paintings' feedback. */
function UiFeedbackForm() {
  const [note, setNote] = useState("");
  const [status, setStatus] = useState("");
  const send = async () => {
    const r = await postJson("/api/ui-feedback", { note, page: location.hash });
    setStatus(r.ok ? "残しました。ありがとうございます" : `残せませんでした（${r.error}）`);
    if (r.ok) setNote("");
  };
  return (
    <details class="ui-feedback">
      <summary>画面への意見</summary>
      <p class="meta">絵の評価とは分けて、この PC の runs フォルダに残します。</p>
      <textarea
        value={note}
        maxLength={1000}
        aria-label="画面への意見"
        onInput={(e) => setNote(e.currentTarget.value)}
      />
      <button type="button" disabled={note.trim() === ""} onClick={send}>
        残す
      </button>
      <p aria-live="polite" class="meta">
        {status}
      </p>
    </details>
  );
}

// ---- Examples (P4) ----

type ExampleCard = Omit<Example, "painting">;

/** Worked examples of briefs, each a real run, with what it cost. Choosing one starts nothing. */
function Examples() {
  const { value, error } = usePolled<{
    examples: ExampleCard[];
    errors: { file: string; error: string }[];
  }>("/api/examples", () => false);
  const [chosen, setChosen] = useState<ExampleCard | undefined>(undefined);
  useEffect(() => {
    document.title = "お題の作例 - Gaka";
  }, []);
  if (value === undefined) {
    return <p>{error === undefined ? "読み込んでいます" : `作例を読めません（${error}）`}</p>;
  }
  return (
    <section aria-labelledby="examples-title">
      <h1 id="examples-title">お題の作例</h1>
      <p class="meta">
        どれも実際に描いた絵です。費用は記録した単価からの目安で、同じお題でも毎回変わります。
      </p>
      {value.errors.map((e) => (
        <p class="warn" key={e.file}>
          {e.file} を読めません（{e.error}）
        </p>
      ))}
      {value.examples.length === 0 ? (
        <p>作例はまだありません。終わった実行から gaka example で作れます。</p>
      ) : (
        <ul class="examples">
          {value.examples.map((e) => (
            <li key={e.id}>
              <article>
                <img
                  src={`/api/examples/${encodeURIComponent(e.id)}/image`}
                  alt={`${e.title} の作例`}
                />
                <h2>{e.title}</h2>
                <p class="meta">
                  {EXAMPLE_CATEGORIES[e.category]}・{e.canvas.width}×{e.canvas.height}・反復{" "}
                  {e.iterations} 回・
                  {e.unmetered
                    ? "費用は記録なし（Claude Code のプラン内で描いた）"
                    : `費用の目安 ${usd(e.costUsd)}`}
                </p>
                <p>{e.brief}</p>
                <p class="meta">
                  {e.models.planner !== undefined ? `Planner ${e.models.planner}・` : ""}Painter{" "}
                  {e.models.painter}・Critic {e.models.critic}
                </p>
                <p class="meta">
                  Gaka {versionLabel(e.gaka)}・{e.paintedOn}
                </p>
                <button type="button" onClick={() => setChosen(e)}>
                  このお題を使う
                </button>
              </article>
            </li>
          ))}
        </ul>
      )}
      {chosen !== undefined && <ExampleStart key={chosen.id} example={chosen} />}
    </section>
  );
}

/**
 * The brief and size of the example, to change before painting. The pages cannot start a run yet
 * (P3), so this gives the command to run on the terminal; nothing starts until a person runs it.
 */
function ExampleStart({ example }: { example: ExampleCard }) {
  const [brief, setBrief] = useState(example.brief);
  const [width, setWidth] = useState(String(example.canvas.width));
  const [height, setHeight] = useState(String(example.canvas.height));
  const [copied, setCopied] = useState("");
  const w = Number(width);
  const h = Number(height);
  const valid = brief.trim() !== "" && Number.isInteger(w) && w > 0 && Number.isInteger(h) && h > 0;
  const command = valid ? paintCommand(brief.trim(), { width: w, height: h }, example.models) : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied("コピーしました");
    } catch {
      setCopied("コピーできませんでした。選んでコピーしてください");
    }
  };
  return (
    <section class="example-start" aria-labelledby="example-start-title">
      <h2 id="example-start-title">「{example.title}」のお題で描く</h2>
      <label>
        お題
        <textarea value={brief} onInput={(e) => setBrief(e.currentTarget.value)} />
      </label>
      <label>
        幅
        <input inputMode="numeric" value={width} onInput={(e) => setWidth(e.currentTarget.value)} />
      </label>
      <label>
        高さ
        <input
          inputMode="numeric"
          value={height}
          onInput={(e) => setHeight(e.currentTarget.value)}
        />
      </label>
      <p class="meta">
        ブラウザから描き始める機能はまだないので、次のコマンドを端末で実行してください。
        {example.unmetered
          ? "描き始めたあと、端末に出る案内のとおりに Claude Code の workflow を起動すると進みます。料金の代わりに、プランの使用量を使います。"
          : "作例と同じモデルを使うので、料金がかかります。"}
      </p>
      {valid ? (
        <>
          <pre>
            <code>{command}</code>
          </pre>
          <button type="button" onClick={copy}>
            コマンドをコピー
          </button>
          <span aria-live="polite" class="meta">
            {copied}
          </span>
        </>
      ) : (
        <p class="warn">お題と、整数の幅と高さを入れてください。</p>
      )}
    </section>
  );
}

const root = document.getElementById("app");
if (root !== null) render(<App />, root);
