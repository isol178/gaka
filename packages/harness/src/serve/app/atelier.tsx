// The atelier of one run: its painting and versions, the three roles, what they handed on and what
// they used (docs/plans/web-ui.md, P2). Runs in the browser.

import type { Painting } from "@gaka/dsl";
import { useEffect, useMemo, useState } from "preact/hooks";
import { COMPARISON_LABEL } from "../../labels.ts";
import type { PersonNote } from "../../notes.ts";
import { canRewind } from "../../rewind.ts";
import type { IterationRecord } from "../../session.ts";
import type { Role } from "../../usage.ts";
import { versionLabel } from "../../version.ts";
import { THUMB } from "../image-size.ts";
import type { RunDetail, RunSummary } from "../runs.ts";
import { runHref } from "./address.ts";
import { ExportPanel } from "./export.tsx";
import { FeedbackPanel } from "./feedback.tsx";
import { StateBadge } from "./history.tsx";
import { fileUrl, getJson, iterFile, once, smallUrl, usePolled, whileRunning } from "./load.ts";
import {
  activeRole,
  lineageOf,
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
import { PaintControl } from "./paint.tsx";
import { Picture } from "./picture.tsx";
import { BUSY_MS } from "./poll.ts";
import { Button, Failed, Field, Loading, Title } from "./ui.tsx";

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

export function Atelier({ run, exporting }: { run: string; exporting: boolean }) {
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
