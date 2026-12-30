// The atelier of one run: its painting and versions, the three roles, what they handed on and what
// they used (docs/plans/web-ui.md, P2). Runs in the browser.

import type { Painting } from "@gaka/dsl";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Composition } from "../../critique.ts";
import { COMPARISON_LABEL } from "../../labels.ts";
import type { PersonNote } from "../../notes.ts";
import { canRewind, isRewound, versionName } from "../../rewind.ts";
import type { IterationRecord } from "../../session.ts";
import type { Role } from "../../usage.ts";
import { versionLabel } from "../../version.ts";
import { CARD, THUMB } from "../image-size.ts";
import type { RunDetail, RunSummary } from "../runs.ts";
import { runHref } from "./address.ts";
import { ExportPanel } from "./export.tsx";
import { FeedbackPanel } from "./feedback.tsx";
import { StateBadge } from "./history.tsx";
import { Live } from "./live.tsx";
import { fileUrl, getJson, iterFile, once, smallUrl, usePolled, whileRunning } from "./load.ts";
import {
  activeRole,
  compositionOf,
  lineageOf,
  noteLines,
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
import { PaintPanel, type PaintRun, StopControl, usePaintRun } from "./paint.tsx";
import { Picture } from "./picture.tsx";
import { BUSY_MS } from "./poll.ts";
import { Badge, Button, Check, Failed, Field, Loading, ratioOf, Title } from "./ui.tsx";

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
  const paint = usePaintRun(run);
  const waiting = paint.question !== undefined;
  /** Numbers over the picture where the eye goes. */
  const [gaze, setGaze] = useState(false);
  /** Sent from this page; which iteration used one comes with the progress. */
  const [sent, setSent] = useState<PersonNote[]>([]);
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
  const live = shown === undefined && s.running && progress !== null ? progress : undefined;
  const image = shown !== undefined ? `${iterFile(shown)}.png` : s.image;
  /** The version the picture is of; the one being painted knows its own. */
  const version = shown ?? (image === null ? undefined : Number(/\d+/.exec(image)?.[0]));
  const reads = compositionOf(
    live === undefined ? version : live.composition?.iteration,
    versions,
    progress,
  );
  // Version 0 of a branched run is the earlier run's; this run has no file for it.
  const pictureOf = (index: number) =>
    index > 0
      ? smallUrl(run, `${iterFile(index)}.png`, CARD)
      : lineage.parent !== null && s.parent !== null && s.parent.iteration > 0
        ? smallUrl(lineage.parent, `${iterFile(s.parent.iteration)}.png`, CARD)
        : undefined;
  const ratio = ratioOf(versions[0]?.painting.canvas ?? s.imageSize);
  return (
    <section aria-labelledby="atelier-title">
      <Brief text={s.brief ?? "お題の記録なし"} />
      {lineage.parent !== null && (
        <p class="meta">
          分岐元: <a href={runHref(lineage.parent)}>{lineage.parent}</a>
        </p>
      )}
      <StatusBar run={s} paint={paint} maxIterations={progress?.maxIterations} />
      {progress?.error !== undefined && !s.running && <p class="warn">{progress.error}</p>}
      {blind && <p class="meta">比べ終わるまで、絵と版の一覧、講評、点数は隠しています。</p>}
      <div class={blind ? "atelier blind-now" : "atelier"}>
        <figure class="picture" hidden={blind} style={{ "--ratio": ratio }}>
          {live !== undefined ? (
            <Live
              run={run}
              progress={live}
              marks={(i) => (gaze ? compositionOf(i, versions, live)?.path : undefined)}
            />
          ) : image !== null ? (
            <Picture
              key={image}
              src={fileUrl(run, image)}
              alt={shown !== undefined ? `反復 ${shown} の絵` : "完成とした絵"}
              // Its place is kept free, so that nothing below it moves once it is there.
              {...(s.imageSize !== null ? { size: s.imageSize } : {})}
              painting={() => paintingOf(run, image.replace(/\.png$/, ".json"))}
              marks={gaze ? reads?.path : undefined}
            />
          ) : (
            <p>まだ絵がありません</p>
          )}
          <figcaption>
            {live !== undefined
              ? "いま描いている絵"
              : shown !== undefined
                ? `反復 ${shown}`
                : `完成とした絵${version === undefined ? "" : `（反復 ${version}）`}`}
          </figcaption>
          {s.running && shown !== undefined && (
            <Button onClick={() => setShown(undefined)}>いま描いている絵を見る</Button>
          )}
          {reads !== undefined && (
            <Gaze
              reads={reads}
              iteration={live?.composition?.iteration ?? version}
              on={gaze}
              onToggle={setGaze}
            />
          )}
        </figure>
        {/* What a person does with the run, in the order it matters while it goes and after. */}
        <div class="side">
          <PaintPanel paint={paint} picture={pictureOf} />
          {progress?.phase === "choosing_final" &&
            s.running &&
            paint.known &&
            paint.mine === undefined && (
              <p class="paint-control panel">
                完成とする版は、実行を始めたターミナルで選んでください。
              </p>
            )}
          {painting && (
            <NoteForm
              run={run}
              notes={noteLines(progress?.notesUsed ?? [], sent)}
              onSent={(note) => setSent((all) => [...all, note])}
            />
          )}
          {!blind && (
            <Versions
              run={run}
              versions={versions}
              shown={shown}
              onShow={setShown}
              onSent={(note) => setSent((all) => [...all, note])}
              rewind={
                painting && progress !== null && canRewind(progress) ? progress.runId : undefined
              }
              branch={!s.running}
            />
          )}
          {!s.running && versions.length > 0 && (
            <FeedbackPanel run={run} versions={versions} onBlind={setBlind} />
          )}
          {!blind && versions.length > 0 && (
            <ExportPanel
              run={run}
              version={shown ?? detail.record?.finalIteration ?? versions.at(-1)?.index ?? 1}
              open={exporting}
              // While the run goes, the page is for following it.
              main={!s.running}
            />
          )}
        </div>
      </div>
      {/* Outside the grid above: a picture that stays in view leaves it only at the end of its grid. */}
      <div class="roles" hidden={blind}>
        <div class="about">
          <RoleDiagram
            working={working}
            running={s.running}
            hasPlanner={hasPlanner}
            selected={role}
            onSelect={setRole}
          />
          <UsageTable usage={usage.filter((u) => role === undefined || u.role === role)} />
          {detail.record?.gaka !== undefined && !s.running && (
            <p class="meta">Gaka {versionLabel(detail.record.gaka)}</p>
          )}
        </div>
        <Messages messages={messages.filter((m) => role === undefined || m.role === role)} />
      </div>
    </section>
  );
}

/** The brief as the heading. A long one is folded to two lines, so that the picture is in view. */
function Brief({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const measure = () => {
      const h1 = box.current?.querySelector("h1");
      // Once it is unfolded nothing is cut off, so it stays what it was found to be.
      if (h1 && !open) setLong(h1.scrollHeight > h1.clientHeight + 1);
    };
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [text, open]);
  return (
    <div class={open ? "title" : "title folded"} ref={box}>
      <Title id="atelier-title">{text}</Title>
      {long && (
        <button type="button" class="unfold" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "お題をたたむ" : "お題をすべて表示"}
        </button>
      )}
    </div>
  );
}

/** How the run stands, in one line that stays at the top of the window, with the way to stop it. */
function StatusBar(props: { run: RunSummary; paint: PaintRun; maxIterations: number | undefined }) {
  const { run: s, paint, maxIterations } = props;
  return (
    <div class="bar">
      <p aria-live="polite">
        {paint.question !== undefined ? (
          <Badge tone="busy">回答待ち</Badge>
        ) : (
          <StateBadge run={s} short />
        )}
        {s.iterations !== null && (
          <span>
            反復 {s.iterations}
            {maxIterations !== undefined ? `/${maxIterations}` : ""}
          </span>
        )}
        {s.spentUsd !== null && (
          <span>
            <span class="wide">費用の目安 </span>
            {s.spentUsd < 0.01 ? usd(s.spentUsd) : `$${s.spentUsd.toFixed(2)}`}
            {s.budgetUsd !== null && <span class="wide"> / 予算 ${s.budgetUsd}</span>}
          </span>
        )}
      </p>
      {paint.question !== undefined && (
        <Button
          onClick={() => {
            const title = document.getElementById("question-title");
            title?.scrollIntoView({ block: "start" });
            title?.focus({ preventScroll: true });
          }}
        >
          質問へ
        </Button>
      )}
      <StopControl paint={paint} />
    </div>
  );
}

/** How the picture reads, as the Critic estimated: in words, and as numbers over the picture. */
function Gaze(props: {
  reads: Composition;
  /** The version it is of: while a new one is painted, the one before. */
  iteration: number | undefined;
  on: boolean;
  onToggle: (on: boolean) => void;
}) {
  const { path, rest, problems = [] } = props.reads;
  return (
    <div class="gaze">
      <Check checked={props.on} onChange={(e) => props.onToggle(e.currentTarget.checked)}>
        視線の順を絵に重ねる
      </Check>
      {props.on && (
        <>
          <ol>
            {path.map((p, i) => (
              <li key={`${i}-${p.what}`}>{p.what}</li>
            ))}
          </ol>
          <p class="meta">
            {rest !== undefined && `視線が止まる所: ${rest}。`}
            構図の問題: {problems.join(" / ") || "なし"}。
            {props.iteration !== undefined && `反復 ${props.iteration} の絵を見た `}Critic
            の推定で、人の視線を測ったものではありません。
          </p>
        </>
      )}
    </div>
  );
}

function RoleDiagram(props: {
  working: Role | undefined;
  running: boolean;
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
      {props.running && <span class="state">{props.working === role ? "作業中" : "待機"}</span>}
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
  onSent: (note: PersonNote) => void;
  /** The run id to send with a rewind, while one can still be asked for. */
  rewind: string | undefined;
  /** The run has ended: a version starts a new run from the start screen. */
  branch?: boolean;
}) {
  const [status, setStatus] = useState("");
  if (props.versions.length === 0) return null;
  const back = async (base: number) => {
    const sent = await postNote(props.run, { base, run: props.rewind });
    setStatus(sent.error ?? "送信しました。次の描き直しで使います");
    if (sent.note !== undefined) props.onSent(sent.note);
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
                {isRewound(it) && it.base !== undefined && `・${versionName(it.base, "から")}`}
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

async function postNote(
  run: string,
  body: Record<string, unknown>,
): Promise<{ note?: PersonNote; error?: string }> {
  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(run)}/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return { note: (await res.json()) as PersonNote };
    const { error } = (await res.json()) as { error?: string };
    return { error: error ?? `送信できませんでした（${res.status}）` };
  } catch (err) {
    return {
      error: `送信できませんでした（${err instanceof Error ? err.message : String(err)}）`,
    };
  }
}

function NoteForm(props: { run: string; notes: string[]; onSent: (note: PersonNote) => void }) {
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");
  return (
    <form
      class="note"
      onSubmit={async (e) => {
        e.preventDefault();
        if (text.trim() === "") return;
        const sent = await postNote(props.run, { text });
        setStatus(sent.error ?? "送信しました");
        if (sent.note === undefined) return;
        props.onSent(sent.note);
        setText("");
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
      {props.notes.length > 0 && (
        <ul class="meta">
          {props.notes.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </form>
  );
}

/** The run that changed last, and the next one as soon as it begins. */
export function Latest() {
  const { value, error } = usePolled<{ runs: RunSummary[] }>("/api/runs", () => BUSY_MS);
  const newest = value?.runs[0];
  // A run that begins in the folder of one that has ended is another one, though its name is the same.
  const seen = useRef({ running: false, begun: 0 });
  if (newest !== undefined && newest.running !== seen.current.running) {
    seen.current = {
      running: newest.running,
      begun: seen.current.begun + (newest.running ? 1 : 0),
    };
  }
  if (value === undefined)
    return error === undefined ? <Loading /> : <Failed>実行を読み込めません（{error}）</Failed>;
  if (newest === undefined) return <p class="notice">実行が始まるのを待っています</p>;
  return (
    <Atelier key={`${newest.name}/${seen.current.begun}`} run={newest.name} exporting={false} />
  );
}
