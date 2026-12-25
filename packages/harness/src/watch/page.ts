// The watch page (gaka watch): follows a run's progress.json and replays each new render op by op,
// like streamed text, with the same renderer the harness uses. When the Painter streams, the
// render grows while it arrives and the replay keeps drawing on. Runs in the browser; no Node imports.
import type { Painting } from "@gaka/dsl";
import { type BrushStep, brushSteps, type Ctx2D, FONTS, renderReplayFrame } from "@gaka/renderer";
import type { LatestRender, Progress } from "../progress.ts";

/** Time between replay frames. A frame is a full re-render, so this also caps the render rate. */
const FRAME_MS = 300;
const POLL_MS = 700;

const PHASE_LABEL: Record<Progress["phase"], string> = {
  starting: "準備しています",
  planning: "計画を立てています",
  painting: "描いています",
  critiquing: "Critic が見ています",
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
  draw(replay);
  timer = setTimeout(tick, FRAME_MS);
}

/** Notes sent from this page, shown until progress.json says which iteration used them. */
const sent: { text: string; at: string }[] = [];

function showNotes(p: Progress | undefined): void {
  const used = p?.notesUsed ?? [];
  const items = sent.map((n) => {
    const hit = used.find((u) => u.at === n.at && u.text === n.text);
    const li = document.createElement("li");
    li.textContent = `${n.text}（${hit ? `反復 ${hit.iteration} で使いました` : "次の描き直しで使います"}）`;
    return li;
  });
  $("notes").replaceChildren(...items);
}

$<HTMLFormElement>("note-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("note-text");
  const text = input.value.trim();
  if (text === "") return;
  void (async () => {
    try {
      const res = await fetch("notes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const body = (await res.json()) as { text: string; at: string; error?: string };
      if (!res.ok) {
        $("note-status").textContent = `送れませんでした: ${body.error ?? res.status}`;
        return;
      }
      sent.push({ text: body.text, at: body.at });
      input.value = "";
      $("note-status").textContent = "送りました";
      showNotes(lastProgress === "" ? undefined : (JSON.parse(lastProgress) as Progress));
    } catch {
      $("note-status").textContent = "送れませんでした: gaka watch に接続できません";
    }
  })();
});

const COMPARED_LABEL = {
  better: "良くなった",
  worse: "悪くなった",
  tie: "引き分け",
  failed: "比較できず",
} as const;

function showProgress(p: Progress): void {
  showNotes(p);
  $("brief").textContent = p.brief;
  const step = p.iteration > 0 ? `反復 ${p.iteration}/${p.maxIterations}・` : "";
  $("phase").textContent = `${step}${PHASE_LABEL[p.phase]}${p.error ? `: ${p.error}` : ""}`;
  const last = p.comparisons?.at(-1);
  const compared = last ? `（前の版との比較: ${COMPARED_LABEL[last]}）` : "";
  $("scores").textContent = p.scores.length > 0 ? `点数: ${p.scores.join(" → ")}${compared}` : "";
  const strip = $("iterations");
  while (strip.children.length < p.scores.length) {
    const n = strip.children.length + 1;
    const img = document.createElement("img");
    img.src = `run/iter-${String(n).padStart(2, "0")}.png`;
    const verdict = p.comparisons?.[n - 1];
    const compared = verdict ? `、前の版より: ${COMPARED_LABEL[verdict]}` : "";
    img.alt = `反復 ${n}（${p.scores[n - 1]} 点${compared}）`;
    img.title = img.alt;
    strip.append(img);
  }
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
      if (lastProgress !== "" && (JSON.parse(lastProgress) as Progress).brief !== p.brief) {
        $("iterations").replaceChildren();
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
