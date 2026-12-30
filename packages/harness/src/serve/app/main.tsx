// The pages of gaka serve (docs/plans/web-ui.md, P2): the history of runs, and the atelier of one
// run with the three roles, what they handed on and what they used. Runs in the browser.

import type { Painting } from "@gaka/dsl";
import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import type { Example } from "../../examples.ts";
import { EXAMPLE_CATEGORIES, paintCommand } from "../../examples-plan.ts";
import { ExportError, exportSize, type ImageFormat } from "../../export-plan.ts";
import { COMPARISON_LABEL, gazePlanLines } from "../../labels.ts";
import type { PersonNote } from "../../notes.ts";
import { canRewind, versionName } from "../../rewind.ts";
import type { IterationRecord } from "../../session.ts";
import type { Role } from "../../usage.ts";
import { versionLabel } from "../../version.ts";
import type { ExportInfo } from "../export-route.ts";
import type { FeedbackSummary, RunFeedback } from "../feedback-route.ts";
import { CARD, type ImageSize, THUMB } from "../image-size.ts";
import type { PaintAnswer } from "../paint-protocol.ts";
import type { ActivePaint, PaintSetupInfo, ProfileChoice } from "../paint-runs.ts";
import type { RunDetail, RunSummary } from "../runs.ts";
import {
  activeRole,
  agreementLine,
  type BlindPair,
  type ChosenModels,
  estimateSpend,
  filterRuns,
  lineageOf,
  modelsIn,
  needsBudget,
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
import { Picture } from "./picture.tsx";
import { ask, BUSY_MS, type Connection, followConnection, IDLE_MS, poll } from "./poll.ts";
import {
  Badge,
  Button,
  ButtonLink,
  Check,
  Failed,
  Field,
  Loading,
  leavePage,
  Title,
} from "./ui.tsx";

const iterFile = (index: number) => `iter-${String(index).padStart(2, "0")}`;
const fileUrl = (run: string, file: string) =>
  `/runs/${encodeURIComponent(run)}/${encodeURIComponent(file)}`;
/** A small picture of a run's PNG, for lists. Where it is shown large, the page uses the whole one. */
const smallUrl = (run: string, file: string, size: ImageSize) =>
  `${fileUrl(run, file)}?size=${size}`;

const getJson = async <T,>(url: string): Promise<T> => (await ask<T>(url)).read();

/** The page the address asks for. */
type Route =
  | { page: "history" }
  | { page: "atelier"; run: string; exporting: boolean }
  | { page: "compare"; runs: [string, string] }
  | { page: "examples" }
  | { page: "example"; id: string }
  | { page: "start"; example?: string; from?: { run: string; iteration: number } };

function routeOf(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  if (parts[0] === "runs" && parts[1])
    return { page: "atelier", run: parts[1], exporting: parts[2] === "export" };
  if (parts[0] === "examples")
    return parts[1] ? { page: "example", id: parts[1] } : { page: "examples" };
  if (parts[0] === "start") {
    if (parts[1] === "example" && parts[2]) return { page: "start", example: parts[2] };
    const iteration = Number(parts[3]);
    if (parts[1] === "from" && parts[2] && Number.isInteger(iteration))
      return { page: "start", from: { run: parts[2], iteration } };
    return { page: "start" };
  }
  if (parts[0] === "compare" && parts[1] && parts[2])
    return { page: "compare", runs: [parts[1], parts[2]] };
  return { page: "history" };
}

const runHref = (name: string) => `#/runs/${encodeURIComponent(name)}`;

function useRoute(): Route {
  const [route, setRoute] = useState(() => routeOf(location.hash));
  useEffect(() => {
    const onChange = () => {
      leavePage();
      setRoute(routeOf(location.hash));
    };
    addEventListener("hashchange", onChange);
    return () => removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

/**
 * What a URL gives, asked for again after the time `next` says, if any; the last good value stays when
 * that fails.
 */
function usePolled<T>(
  url: string,
  next: (value: T) => number | undefined,
): { value?: T; error?: string } {
  const [state, setState] = useState<{ value?: T; error?: string }>({});
  useEffect(
    () =>
      poll<T>(url, next, {
        onValue: (value) => setState({ value }),
        onError: (error) => setState((s) => (s.error === error ? s : { ...s, error })),
      }),
    [url],
  );
  return state;
}

/** For what is read once. */
const once = () => undefined;
const whileRunning = (d: RunDetail) => (d.summary.running ? BUSY_MS : undefined);

/** Says that the server is gone, for as long as it is: the pages then show what they last got. */
function ConnectionLine() {
  const [c, setC] = useState<Connection>({ lost: false });
  useEffect(() => followConnection(setC), []);
  if (!c.lost) return null;
  return (
    <p class="lost" role="alert">
      サーバーに接続できません。gaka serve が動いているか確かめてください。
      {c.last !== undefined &&
        `最後に取得した時刻: ${c.last.toLocaleTimeString("ja-JP", { hour12: false })}`}
    </p>
  );
}

/** The pages in the header. A page reached from another one counts as part of it. */
const NAV: { href: string; name: string; pages: Route["page"][] }[] = [
  { href: "#/", name: "履歴", pages: ["history", "atelier", "compare"] },
  { href: "#/start", name: "描き始める", pages: ["start"] },
  { href: "#/examples", name: "作例", pages: ["examples", "example"] },
];

function App() {
  const route = useRoute();
  return (
    <>
      <header class="top">
        <a href="#/" class="home">
          Gaka
        </a>
        <nav aria-label="画面">
          {NAV.map(({ href, name, pages }) => (
            <a
              key={href}
              href={href}
              {...(pages.includes(route.page)
                ? { "aria-current": route.page === pages[0] ? "page" : "true" }
                : {})}
            >
              {name}
            </a>
          ))}
        </nav>
        <span class="meta">この PC 内だけで動作しています</span>
        <UiFeedbackForm />
      </header>
      <ConnectionLine />
      <main>
        {route.page === "atelier" && (
          <Atelier key={route.run} run={route.run} exporting={route.exporting} />
        )}
        {route.page === "compare" && <Compare runs={route.runs} />}
        {route.page === "history" && <History />}
        {route.page === "examples" && <Examples />}
        {route.page === "example" && <ExampleDetail key={route.id} id={route.id} />}
        {route.page === "start" && (
          <Start
            key={`${route.example ?? ""}/${route.from?.run ?? ""}/${route.from?.iteration ?? ""}`}
            {...(route.example !== undefined ? { example: route.example } : {})}
            {...(route.from !== undefined ? { from: route.from } : {})}
          />
        )}
      </main>
    </>
  );
}

// ---- History ----

function History() {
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
function StateBadge({ run }: { run: RunSummary }) {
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

function Compare(props: { runs: [string, string] }) {
  useEffect(() => {
    document.title = "比較 - Gaka";
  }, []);
  return (
    <section aria-labelledby="compare-title">
      <Title id="compare-title">2件の比較</Title>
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
    whileRunning,
  );
  if (value === undefined)
    return error === undefined ? <Loading /> : <Failed>読み込めません（{error}）</Failed>;
  const s = value.summary;
  return (
    <article>
      <h2>
        <a href={runHref(name)}>{s.brief ?? name}</a>
      </h2>
      {s.image !== null && (
        <Picture src={fileUrl(name, s.image)} alt={`${s.brief ?? name} の絵`} size={s.imageSize} />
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
          timer = setTimeout(() => setAttempt((n) => n + 1), BUSY_MS);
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

/** The painting of a version, with every line of its scripts. */
const paintingOf = async (run: string, file: string): Promise<Painting> =>
  (await getJson<IterationRecord>(fileUrl(run, file))).painting;

function Atelier({ run, exporting }: { run: string; exporting: boolean }) {
  const { value: detail, error } = usePolled<RunDetail>(
    `/api/runs/${encodeURIComponent(run)}`,
    whileRunning,
  );
  const files = useIterationFiles(detail);
  const { value: history } = usePolled<{ runs: RunSummary[] }>("/api/runs", once);
  const lineage = lineageOf(run, history?.runs ?? []);
  const origin = useOrigin(detail, lineage.parent);
  const [role, setRole] = useState<Role | undefined>(undefined);
  const [shown, setShown] = useState<number | undefined>(undefined);
  // While a person compares two versions blind, nothing else on the page names or scores them.
  const [blind, setBlind] = useState(false);
  // A run started from these pages that waits for the person's answer.
  const [waiting, setWaiting] = useState(false);
  const s = detail?.summary;
  useEffect(() => {
    if (s !== undefined)
      document.title = `${waiting ? "回答待ち・" : ""}${stateLabel(s.state)}・${s.brief ?? run} - Gaka`;
  }, [s?.state, s?.brief, waiting]);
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
    return error === undefined ? <Loading /> : <Failed>この実行を開けません（{error}）</Failed>;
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
  // A version that is finished can be painted once more; the one being painted still changes.
  const still =
    shown !== undefined
      ? `${iterFile(shown)}.json`
      : s.running
        ? undefined
        : s.image?.replace(/\.png$/, ".json");
  const maxIterations = progress?.maxIterations;
  return (
    <section class="atelier" aria-labelledby="atelier-title">
      <div class="status">
        <Title id="atelier-title">{s.brief ?? "お題の記録なし"}</Title>
        <p aria-live="polite">
          <StateBadge run={s} /> 反復 {s.iterations ?? "記録なし"}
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
      <PaintControl run={run} onWaiting={setWaiting} />
      {blind && <p class="meta">比べ終わるまで、絵と版の一覧、講評、点数は隠しています。</p>}
      <figure class="picture" hidden={blind}>
        {picture !== undefined ? (
          <Picture
            key={still ?? "latest"}
            src={picture}
            alt={
              shown !== undefined ? `反復 ${shown} の絵` : s.running ? "最新の絵" : "完成とした絵"
            }
            {...(still !== undefined ? { painting: () => paintingOf(run, still) } : {})}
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
          branch={!s.running}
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
          main={!waiting}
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
      <h2>3つの役割</h2>
      <ol class="cycle" aria-label="役割の受け渡し順">
        {roles.map((r) => (
          <li key={r}>{node(r)}</li>
        ))}
      </ol>
      <p class="meta">
        {props.hasPlanner
          ? "Planner → Painter → Critic → Planner の順に受け渡します。"
          : "Planner なし: Critic の指摘が Painter に直接渡ります。"}
        役割を押すと、その役割の発言と使用量だけを表示します。
      </p>
    </div>
  );
}

function UsageTable({ usage }: { usage: ReturnType<typeof usageByRole> }) {
  if (usage.length === 0) return <p class="meta">使用量の記録がありません。</p>;
  return (
    // The box takes the focus so that the keyboard can scroll it on a narrow screen.
    // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls.
    <section class="scroll" aria-label="トークンと費用" tabIndex={0}>
      <table class="usage">
        <caption>トークンと費用（呼び出しが終わるたびに更新。費用は記録できた分の目安）</caption>
        <thead>
          <tr>
            <th scope="col">役割</th>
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
    </section>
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
  /** The run has ended: a version starts a new run from the start screen. */
  branch?: boolean;
}) {
  const [status, setStatus] = useState("");
  if (props.versions.length === 0) return null;
  const back = async (base: number) => {
    setStatus(await postNote(props.run, { base, run: props.rewind }));
  };
  return (
    <div class="versions">
      <h2>版の一覧</h2>
      <ol>
        {props.versions.map((it) => (
          <li key={it.index}>
            <button
              type="button"
              class="version"
              aria-pressed={props.shown === it.index}
              onClick={() => props.onShow(props.shown === it.index ? undefined : it.index)}
            >
              <img
                loading="lazy"
                src={smallUrl(props.run, `${iterFile(it.index)}.png`, THUMB)}
                alt=""
                width={it.painting.canvas.width}
                height={it.painting.canvas.height}
              />
              <span>
                反復 {it.index}・{it.critique.score} 点
                {it.comparison !== undefined ? `・${COMPARISON_LABEL[it.comparison.verdict]}` : ""}
              </span>
            </button>
            {props.rewind !== undefined && (
              <Button onClick={() => back(it.index)}>この版から描き直す</Button>
            )}
            {props.rewind === undefined && props.branch === true && (
              <a
                href={`#/start/from/${encodeURIComponent(props.run)}/${it.index}`}
                class="branch-link"
              >
                この版から描き直す
              </a>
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
    if (res.ok) return "送信しました。次の描き直しで使います";
    const { error } = (await res.json()) as { error?: string };
    return error ?? `送信できませんでした（${res.status}）`;
  } catch (err) {
    return `送信できませんでした（${err instanceof Error ? err.message : String(err)}）`;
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
        if (result.startsWith("送信しました")) setText("");
      }}
    >
      <Field label="次の描き直しへの指示">
        <input
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
          placeholder="例: 空をもっと暗く"
        />
      </Field>
      <Button type="submit">送信</Button>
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
  jpeg: "共有や投稿に。ファイルが小さく、細かい筆致がわずかに粗くなります。背景は透過できません",
  svg: "ベクター編集ソフトでの加工に。数 MB になることがあります",
};

/**
 * The layer offered to leave out when the background goes clear: the bottom one, unless it is the
 * only one. Which layer is the background is for the person (D25).
 */
function firstOmit(layers: string[]): string[] {
  return layers.length > 1 && layers[0] !== undefined ? [layers[0]] : [];
}

function ExportPanel(props: {
  run: string;
  version: number;
  open: boolean;
  /** Whether this is what the page is for now: not while a question waits for the person. */
  main: boolean;
}) {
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
      class="export panel"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>反復 {props.version} を書き出す</summary>
      <fieldset>
        <legend>形式</legend>
        {info.formats.map((f) => (
          <Check
            key={f}
            name="format"
            checked={format === f}
            disabled={f === "jpeg" && transparent}
            onChange={() => setFormat(f)}
          >
            {f.toUpperCase()}
          </Check>
        ))}
        <p class="meta">{FORMAT_NOTE[format]}</p>
      </fieldset>
      <fieldset>
        <legend>大きさ</legend>
        <Field label="指定方法">
          <select
            value={mode}
            onChange={(e) => setMode(e.currentTarget.value as "scale" | "width" | "height")}
          >
            <option value="scale">倍率</option>
            <option value="width">幅（px）</option>
            <option value="height">高さ（px）</option>
          </select>
        </Field>
        {mode === "scale" ? (
          <Field label="倍率">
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
          </Field>
        ) : (
          <Field label={mode === "width" ? "幅" : "高さ"}>
            <input
              inputMode="numeric"
              value={pixels}
              onInput={(e) => setPixels(e.currentTarget.value)}
            />
          </Field>
        )}
        <p class="meta" aria-live="polite">
          {size !== undefined
            ? `書き出す大きさ: ${size.width}×${size.height}px（長い辺は ${info.maxLongSide}px まで）`
            : sizeError}
        </p>
      </fieldset>
      {format === "jpeg" && (
        <Field label="画質（1〜100）">
          <input
            type="number"
            min={1}
            max={100}
            value={quality}
            onInput={(e) => setQuality(e.currentTarget.value)}
          />
        </Field>
      )}
      {format !== "jpeg" && (
        <fieldset>
          <legend>背景</legend>
          <Check checked={transparent} onChange={(e) => toggleTransparent(e.currentTarget.checked)}>
            背景を透過する
          </Check>
          {transparent && (
            <>
              <p class="meta">
                外すレイヤーを選んでください。半透明の筆致は下の色が透けなくなるので、見え方が変わることがあります。
              </p>
              {info.layers.map((l) => (
                <Check
                  key={l}
                  checked={omit.includes(l)}
                  onChange={(e) =>
                    setOmit((o) => (e.currentTarget.checked ? [...o, l] : o.filter((x) => x !== l)))
                  }
                >
                  {l} を外す
                </Check>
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
        <ButtonLink
          {...(props.main ? { kind: "main" as const } : {})}
          href={`${base}/export?${query.toString()}`}
          download
        >
          書き出す
        </ButtonLink>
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
  const { value } = usePolled<FeedbackSummary>("/api/feedback", once);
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

/** What a person thinks of these pages, kept apart from the paintings' feedback. */
function UiFeedbackForm() {
  const [note, setNote] = useState("");
  const [status, setStatus] = useState("");
  const send = async () => {
    const r = await postJson("/api/ui-feedback", { note, page: location.hash });
    setStatus(r.ok ? "保存しました。ありがとうございます" : `保存できませんでした（${r.error}）`);
    if (r.ok) setNote("");
  };
  return (
    <details class="ui-feedback">
      <summary>画面への意見</summary>
      <p class="meta">絵の評価とは分けて、この PC の runs フォルダに保存します。</p>
      <textarea
        value={note}
        maxLength={1000}
        aria-label="画面への意見"
        onInput={(e) => setNote(e.currentTarget.value)}
      />
      <Button disabled={note.trim() === ""} onClick={send}>
        保存
      </Button>
      <p aria-live="polite" class="meta">
        {status}
      </p>
    </details>
  );
}

// ---- Examples (P4) ----

type ExampleCard = Omit<Example, "painting">;

interface ExampleList {
  examples: ExampleCard[];
  errors: { file: string; error: string }[];
}

const exampleHref = (id: string) => `#/examples/${encodeURIComponent(id)}`;
const exampleUrl = (id: string, what: string) => `/api/examples/${encodeURIComponent(id)}/${what}`;

/** What an example is and what it cost, on the list and on its own page. */
function ExampleFacts({ example: e }: { example: ExampleCard }) {
  return (
    <>
      <p class="meta">
        {EXAMPLE_CATEGORIES[e.category]}・{e.canvas.width}×{e.canvas.height}・反復 {e.iterations}{" "}
        回・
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
    </>
  );
}

/** Worked examples of briefs, each a real run. */
function Examples() {
  const { value, error } = usePolled<ExampleList>("/api/examples", once);
  useEffect(() => {
    document.title = "お題の作例 - Gaka";
  }, []);
  if (value === undefined) {
    return error === undefined ? <Loading /> : <Failed>作例を読み込めません（{error}）</Failed>;
  }
  return (
    <section aria-labelledby="examples-title">
      <Title id="examples-title">お題の作例</Title>
      <p class="meta">
        どれも実際に描いた絵です。費用は記録した単価からの目安で、同じお題でも毎回変わります。絵を選ぶと、拡大や描く様子の再生ができます。
      </p>
      {value.errors.map((e) => (
        <p class="warn" key={e.file}>
          {e.file} を読み込めません（{e.error}）
        </p>
      ))}
      {value.examples.length === 0 ? (
        <p class="notice">作例はまだありません。終わった実行から gaka example で作れます。</p>
      ) : (
        <ul class="examples">
          {value.examples.map((e) => (
            <li key={e.id}>
              <article class="panel">
                <a href={exampleHref(e.id)}>
                  <img
                    loading="lazy"
                    src={`${exampleUrl(e.id, "image")}?size=${CARD}`}
                    alt=""
                    width={e.canvas.width}
                    height={e.canvas.height}
                  />
                  <h2>{e.title}</h2>
                </a>
                <ExampleFacts example={e} />
                <p class="buttons">
                  <ButtonLink href={`#/start/example/${encodeURIComponent(e.id)}`}>
                    このお題で描き始める
                  </ButtonLink>
                </p>
              </article>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One example, large: to look at closely, to see painted, and to start from. */
function ExampleDetail({ id }: { id: string }) {
  const { value, error } = usePolled<ExampleList>("/api/examples", once);
  const example = value?.examples.find((e) => e.id === id);
  useEffect(() => {
    document.title = `${example?.title ?? "お題の作例"} - Gaka`;
  }, [example?.title]);
  if (value === undefined) {
    return error === undefined ? <Loading /> : <Failed>作例を読み込めません（{error}）</Failed>;
  }
  if (example === undefined) return <Failed>この作例は見つかりません</Failed>;
  return (
    <section class="example" aria-labelledby="example-title">
      <figure class="picture">
        <Picture
          src={exampleUrl(id, "image")}
          preview={`${exampleUrl(id, "image")}?size=${CARD}`}
          alt={`「${example.title}」の絵`}
          size={{ width: example.canvas.width, height: example.canvas.height }}
          painting={() => getJson<Painting>(exampleUrl(id, "painting"))}
        />
      </figure>
      <div>
        <Title id="example-title">{example.title}</Title>
        <ExampleFacts example={example} />
        <p class="buttons">
          <ButtonLink kind="main" href={`#/start/example/${encodeURIComponent(id)}`}>
            このお題で描き始める
          </ButtonLink>
          <ButtonLink href="#/examples">作例の一覧へ</ButtonLink>
        </p>
        <details class="panel">
          <summary>ターミナル用のコマンドを見る</summary>
          <ExampleStart example={example} />
        </details>
      </div>
    </section>
  );
}

/**
 * The brief and size of the example, to change before painting on the terminal: this gives the
 * command, and nothing starts until a person runs it.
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
      <h2 id="example-start-title">「{example.title}」のお題をターミナルで描く</h2>
      <Field label="お題">
        <textarea value={brief} onInput={(e) => setBrief(e.currentTarget.value)} />
      </Field>
      <Field label="幅">
        <input inputMode="numeric" value={width} onInput={(e) => setWidth(e.currentTarget.value)} />
      </Field>
      <Field label="高さ">
        <input
          inputMode="numeric"
          value={height}
          onInput={(e) => setHeight(e.currentTarget.value)}
        />
      </Field>
      <p class="meta">
        ターミナルで描くときは、次のコマンドを実行してください。
        {example.unmetered
          ? "描き始めたあと、ターミナルに出る案内に従って Claude Code の workflow を起動すると進みます。料金の代わりに、プランの使用量を使います。"
          : "作例と同じモデルを使うので、料金がかかります。"}
      </p>
      {valid ? (
        <>
          <pre>
            <code>{command}</code>
          </pre>
          <Button onClick={copy}>コマンドをコピー</Button>
          <span aria-live="polite" class="meta">
            {copied}
          </span>
        </>
      ) : (
        <p class="warn">お題と、幅と高さ（整数）を入力してください。</p>
      )}
    </section>
  );
}

// ---- Start, and the run started from these pages (P3) ----

type PaintState = { active: ActivePaint | null };

/** A model as the start screen lists it: price or workflow, and why it cannot be used. */
function profileLabel(p: ProfileChoice): string {
  const price =
    p.pricing === null
      ? "Claude Code の workflow"
      : `入力 $${p.pricing.inputPerMTok}・出力 $${p.pricing.outputPerMTok}（100万トークンあたり）`;
  const notes = [price, ...(p.vision ? [] : ["画像を見られない"])];
  return `${p.id}（${notes.join("・")}）${p.missing !== undefined ? `: ${p.missing} が未設定` : ""}`;
}

function ModelSelect(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  profiles: ProfileChoice[];
  extra?: { value: string; label: string }[];
}) {
  return (
    <Field label={props.label}>
      <select value={props.value} onChange={(e) => props.onChange(e.currentTarget.value)}>
        {(props.extra ?? [{ value: "", label: "選んでください" }]).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
        {props.profiles.map((p) => (
          <option key={p.id} value={p.id} disabled={p.missing !== undefined}>
            {profileLabel(p)}
          </option>
        ))}
      </select>
    </Field>
  );
}

const asNumber = (text: string) => (text.trim() === "" ? undefined : Number(text));

/**
 * はじめる: the brief, the model of each role, the iterations and the spending limit, with the
 * rest folded away (section 5). A version of an ended run can be the starting point instead.
 */
function Start(props: { example?: string; from?: { run: string; iteration: number } }) {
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
    return error === undefined ? <Loading /> : <Failed>設定を読み込めません（{error}）</Failed>;
  }
  const byId = new Map(setup.profiles.map((p) => [p.id, p]));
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
async function postPaint(path: string, body: unknown): Promise<string | undefined> {
  const r = await postJson(path, body);
  return r.ok ? undefined : (r.error ?? "送信できませんでした");
}

/**
 * The run this atelier shows, when it was started from these pages: its questions for the person,
 * the command a workflow waits for, and the two ways to stop (D9).
 */
function PaintControl(props: { run: string; onWaiting: (waiting: boolean) => void }) {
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

const root = document.getElementById("app");
if (root !== null) render(<App />, root);
