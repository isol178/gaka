// The watch page (gaka watch): follows a run's progress.json and replays each new render op by op,
// like streamed text, with the same renderer the harness uses. When the Painter streams, the
// render grows while it arrives and the replay keeps drawing on. Runs in the browser; no Node imports.
import type { Painting } from "@gaka/dsl";
import { type BrushStep, brushSteps, type Ctx2D, FONTS, renderReplayFrame } from "@gaka/renderer";
import { CHECK_LABEL, findingLine } from "../labels.ts";
import type { PersonNote } from "../notes.ts";
import type { LatestRender, Progress } from "../progress.ts";
import { canRewind, versionName } from "../rewind.ts";

/** Time between replay frames. A frame is a full re-render, so this also caps the render rate. */
const FRAME_MS = 300;
const POLL_MS = 700;

const PHASE_LABEL: Record<Progress["phase"], string> = {
  starting: "準備しています",
  planning: "計画を立てています",
  defining: "指摘を要件にまとめています",
  painting: "描いています",
  critiquing: "Critic が見ています",
  choosing_final: "完成とする版を端末で尋ねています",
  done: "完成",
  max_iterations: "反復の上限で終了",
  target_score: "目標点に届いて終了",
  budget: "予算に達する前に終了",
  declined: "構図の大きな変更を見送って終了",
  plan_rejected: "計画を却下して終了",
  invalid_output: "規定を満たす出力が得られず終了",
  refused: "モデルが応答を拒否して終了",
  error: "エラーで中断",
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("canvas");
const ctx = canvas.getContext("2d", { willReadFrequently: true }) as unknown as Ctx2D | null;

interface Replay {
  iteration: number;
  painting: Painting;
  steps: BrushStep[];
  frame: number;
}
let replay: Replay | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastProgress = "";
let lastLatest = "";

let fonts: Promise<unknown> | undefined;

/** Loads the fonts the first time a painting has text; without them it is drawn in another font. */
function loadFonts(p: Painting): Promise<unknown> | undefined {
  if (!p.layers.some((l) => l.ops.some((o) => o.op === "text"))) return undefined;
  fonts ??= Promise.all(
    Object.values(FONTS).map(async ({ family, file }) => {
      document.fonts.add(await new FontFace(family, `url(fonts/${file})`).load());
    }),
  ).catch((err: unknown) => console.error("gaka watch: cannot load the fonts", err));
  return fonts;
}

/** True when `next` starts with the first `count` steps of `prev`. */
function continues(prev: BrushStep[], next: BrushStep[], count: number): boolean {
  if (next.length < count) return false;
  for (let i = 0; i < count; i++) {
    if (prev[i]?.layer !== next[i]?.layer || prev[i]?.op !== next[i]?.op) return false;
  }
  return true;
}

/** The newest estimate of how the eye moves; it is about one iteration's picture. */
let gaze: Progress["composition"];

/** Numbers on the picture, only while the picture they are about is shown. */
function markGaze(): void {
  const on = $<HTMLInputElement>("gaze-toggle").checked && gaze?.iteration === replay?.iteration;
  const marks = (on ? (gaze?.path ?? []) : []).map((p, i) => {
    const mark = document.createElement("span");
    mark.textContent = String(i + 1);
    mark.style.left = `${p.x * 100}%`;
    mark.style.top = `${p.y * 100}%`;
    return mark;
  });
  $("gaze-marks").replaceChildren(...marks);
}
$("gaze-toggle").addEventListener("change", markGaze);

function showGaze(p: Progress): void {
  gaze = p.composition;
  $("gaze").hidden = gaze === undefined;
  if (gaze !== undefined) {
    $("gaze-title").textContent = `反復 ${gaze.iteration} の視線の順（推定）`;
    const stops = gaze.path.map(({ what }) => {
      const li = document.createElement("li");
      li.textContent = what;
      return li;
    });
    $("gaze-path").replaceChildren(...stops);
    const rest = gaze.rest === undefined ? "" : `止まる所: ${gaze.rest}。`;
    $("gaze-notes").textContent =
      `${rest}構図の問題: ${(gaze.problems ?? []).join(" / ") || "なし"}`;
  }
  markGaze();
}

function draw(r: Replay): void {
  if (!ctx) return;
  if (canvas.width !== r.painting.canvas.width) canvas.width = r.painting.canvas.width;
  if (canvas.height !== r.painting.canvas.height) canvas.height = r.painting.canvas.height;
  renderReplayFrame(ctx, r.painting, r.steps, r.frame);
  const step = r.steps[r.frame - 1];
  $("stroke").textContent =
    r.steps.length === 0
      ? ""
      : `${step ? `${step.layer} の ${step.op + 1} 筆目` : "下地"}（${r.frame}/${r.steps.length}）`;
}

function tick(): void {
  timer = undefined;
  if (!replay || replay.frame >= replay.steps.length) return;
  replay.frame += 1;
  draw(replay);
  timer = setTimeout(tick, FRAME_MS);
}

function startReplay(latest: LatestRender): void {
  const steps = brushSteps(latest.painting, latest.changed);
  // A streaming Painter sends the same render again with more ops: carry on from the frame
  // already shown. Anything else (a new iteration, a retried reply) starts over at once.
  if (
    replay &&
    replay.iteration === latest.iteration &&
    continues(replay.steps, steps, replay.frame)
  ) {
    replay.painting = latest.painting;
    replay.steps = steps;
    if (timer === undefined) tick();
    return;
  }
  if (timer !== undefined) clearTimeout(timer);
  replay = { iteration: latest.iteration, painting: latest.painting, steps, frame: 0 };
  markGaze();
  draw(replay);
  timer = setTimeout(tick, FRAME_MS);
}

/** Notes sent from this page, shown until progress.json says which iteration used them. */
const sent: PersonNote[] = [];

/** What a note asks for, in words: the version to go back to, the instruction, or both. */
function noteLabel(n: PersonNote): string {
  return [
    ...(n.base === undefined ? [] : [versionName(n.base, "から描き直す")]),
    ...(n.text === undefined ? [] : [n.text]),
  ].join(": ");
}

function showNotes(p: Progress | undefined): void {
  const used = p?.notesUsed ?? [];
  const items = sent.map((n) => {
    const hit = used.find((u) => u.at === n.at && u.text === n.text && u.base === n.base);
    const li = document.createElement("li");
    li.textContent = `${noteLabel(n)}（${hit ? `反復 ${hit.iteration} で使いました` : "次の描き直しで使います"}）`;
    return li;
  });
  $("notes").replaceChildren(...items);
}

/** Sends an instruction, or a version to paint from next, to the running run. */
async function send(body: { text?: string; base?: number; run?: string }): Promise<boolean> {
  try {
    const res = await fetch("notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const reply = (await res.json()) as PersonNote & { error?: string };
    if (!res.ok) {
      $("note-status").textContent = `送れませんでした: ${reply.error ?? res.status}`;
      return false;
    }
    sent.push(reply);
    $("note-status").textContent = "送りました";
    showNotes(lastProgress === "" ? undefined : (JSON.parse(lastProgress) as Progress));
    return true;
  } catch {
    $("note-status").textContent = "送れませんでした: gaka watch に接続できません";
    return false;
  }
}

$<HTMLFormElement>("note-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("note-text");
  const text = input.value.trim();
  if (text === "") return;
  void send({ text }).then((ok) => {
    if (ok) input.value = "";
  });
});

const COMPARED_LABEL = {
  better: "良くなった",
  worse: "悪くなった",
  tie: "引き分け",
  failed: "比較できず",
} as const;

/** Shows which findings led to which requirements, and how the Critic's checks went. */
function showRequirements(p: Progress): void {
  const section = $("requirements");
  const d = p.requirements;
  section.hidden = d === undefined;
  if (d === undefined) return;
  const el = (tag: string, text: string, className = "") => {
    const e = document.createElement(tag);
    e.textContent = text;
    e.className = className;
    return e;
  };
  const textOf = (id: string) => {
    const f = d.findings.find((x) => x.id === id);
    return f === undefined ? "" : findingLine(f);
  };
  const list = document.createElement("ul");
  for (const n of d.needs) {
    const item = el("li", `要求: ${n.need}`);
    const inner = document.createElement("ul");
    for (const id of n.from) inner.append(el("li", `指摘 ${id}: ${textOf(id)}`, "from"));
    for (const r of d.requirements.filter((x) => x.need === n.id)) {
      const c = d.checks?.find((x) => x.id === r.id);
      const went = c === undefined ? "確認前" : `${CHECK_LABEL[c.result]}: ${c.evidence}`;
      inner.append(el("li", `要件 ${r.id}: ${r.statement}（${went}）`));
    }
    item.append(inner);
    list.append(item);
  }
  for (const t of d.triage) {
    if (t.decision === "adopt") continue;
    const what = t.decision === "defer" ? "後回し" : "見送り";
    list.append(
      el("li", `${what} ${t.finding}: ${textOf(t.finding)}（${t.reason ?? ""}）`, "from"),
    );
  }
  section.replaceChildren(el("h2", `反復 ${d.iteration} の要件`), list);
}

function showProgress(p: Progress): void {
  showGaze(p);
  showRequirements(p);
  showNotes(p);
  $("brief").textContent = p.brief;
  const step = p.iteration > 0 ? `反復 ${p.iteration}/${p.maxIterations}・` : "";
  $("phase").textContent = `${step}${PHASE_LABEL[p.phase]}${p.error ? `: ${p.error}` : ""}`;
  const last = p.comparisons?.at(-1);
  const lastBase = p.bases?.at(-1);
  const compared = last
    ? `（${lastBase == null ? "前の版との比較" : versionName(lastBase, "との比較")}: ${COMPARED_LABEL[last]}）`
    : "";
  $("scores").textContent = p.scores.length > 0 ? `点数: ${p.scores.join(" → ")}${compared}` : "";
  const strip = $("iterations");
  while (strip.children.length < p.scores.length) {
    const n = strip.children.length + 1;
    const base = p.bases?.[n - 1];
    const verdict = p.comparisons?.[n - 1];
    const against = base == null ? "前の版より" : versionName(base, "より");
    const compared = verdict ? `、${against}: ${COMPARED_LABEL[verdict]}` : "";
    const img = document.createElement("img");
    // The run in the address keeps the browser from reusing another run's picture.
    img.src = `run/iter-${String(n).padStart(2, "0")}.png?run=${p.runId}`;
    img.alt = `反復 ${n}（${p.scores[n - 1]} 点${compared}）`;
    img.title = img.alt;
    const caption = document.createElement("figcaption");
    caption.textContent = `反復 ${n}（${p.scores[n - 1]} 点）${base == null ? "" : `・${versionName(base, "から")}`}`;
    const pick = document.createElement("button");
    pick.type = "button";
    pick.textContent = "この版から描き直す";
    pick.setAttribute("aria-label", `反復 ${n} から描き直す`);
    pick.addEventListener("click", () => void send({ base: n, run: p.runId }));
    const figure = document.createElement("figure");
    figure.append(img, caption, pick);
    strip.append(figure);
  }
  for (const pick of strip.querySelectorAll("button")) pick.hidden = !canRewind(p);
  if (p.finalIteration !== undefined)
    $("phase").textContent += `・完成とした版: ${versionName(p.finalIteration)}`;
  document.title = `Gaka: ${PHASE_LABEL[p.phase]}`;
}

async function fetchText(path: string): Promise<string | undefined> {
  const res = await fetch(path, { cache: "no-store" });
  return res.ok ? res.text() : undefined;
}

async function poll(): Promise<void> {
  try {
    const progress = await fetchText("run/progress.json");
    if (progress === undefined) {
      $("phase").textContent = "実行が始まるのを待っています";
    } else if (progress !== lastProgress) {
      const p = JSON.parse(progress) as Progress;
      // A different run (gaka watch follows the newest one) starts with a clean strip.
      if (lastProgress !== "" && (JSON.parse(lastProgress) as Progress).runId !== p.runId) {
        $("iterations").replaceChildren();
        $("note-status").textContent = "";
        sent.length = 0;
      }
      lastProgress = progress;
      showProgress(p);
    }
    const latest = await fetchText("run/latest.json");
    if (latest !== undefined && latest !== lastLatest) {
      lastLatest = latest;
      const render = JSON.parse(latest) as LatestRender;
      await loadFonts(render.painting);
      startReplay(render);
    }
  } catch {
    $("phase").textContent = "gaka watch に接続できません";
  }
  setTimeout(poll, POLL_MS);
}

void poll();
