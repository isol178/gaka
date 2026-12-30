// The painting of a run that goes, as it is being painted, and what goes on while there is nothing
// new to see (docs/plans/web-ui-refresh.md, P6). Runs in the browser.
import { useEffect, useRef, useState } from "preact/hooks";
import type { LatestRender, Progress } from "../../progress.ts";
import { LivePainter, type OnCanvas } from "../live-painter.ts";
import { loadFonts } from "../painting-in-page.ts";
import { fileUrl } from "./load.ts";
import { type Point, sinceText, strokeText, workText } from "./model.ts";
import { Enlarged, Marks } from "./picture.tsx";
import { poll } from "./poll.ts";
import { Button } from "./ui.tsx";

/** How often the newest render is asked for. One that has not changed is not sent again. */
const LIVE_MS = 700;

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function Live(props: {
  run: string;
  progress: Progress;
  /** Where the eye goes in the picture of an iteration, to lay over it. */
  marks: (iteration: number) => Point[] | undefined;
}) {
  const { run, progress } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const painter = useRef<LivePainter | undefined>(undefined);
  const [now, setNow] = useState<OnCanvas | undefined>(undefined);
  const [large, setLarge] = useState<string | undefined>(undefined);
  const { runId } = progress;
  useEffect(() => {
    if (canvas.current === null) return;
    const mine = new LivePainter(canvas.current, setNow);
    painter.current = mine;
    let stopped = false;
    // What was there before the person came is shown as it is; from then on they see it painted.
    let first = true;
    let newest: LatestRender | undefined;
    const stop = poll<LatestRender>(fileUrl(run, "latest.json"), () => LIVE_MS, {
      onValue: async (render) => {
        const atOnce = first || still();
        first = false;
        // One that an earlier run left in the same folder.
        if (render.runId !== undefined && render.runId !== runId) return;
        newest = render;
        await loadFonts(render.painting);
        // A newer one may have come while the fonts did.
        if (!stopped && newest === render) mine.show(render, atOnce);
      },
      // There is none before the first strokes, which are then to be seen as soon as they come.
      onError: () => {
        first = false;
      },
      retryMs: LIVE_MS,
    });
    return () => {
      stopped = true;
      stop();
      mine.stop();
    };
  }, [run, runId]);
  const seen = now?.iteration;
  return (
    <div class="picture-box">
      <div class="with-marks" hidden={now === undefined}>
        <canvas
          ref={canvas}
          role="img"
          aria-label={seen === undefined ? "描いている絵" : `反復 ${seen} の絵`}
        />
        {seen !== undefined && <Marks at={props.marks(seen)} />}
      </div>
      {now === undefined && <p class="no-image">まだ絵がありません</p>}
      <Doing progress={progress} />
      <p class="meta stroke">{now === undefined ? "" : strokeText(now)}</p>
      {now !== undefined && (
        <div class="buttons">
          <Button onClick={() => painter.current?.again()} disabled={now.moving || now.of === 0}>
            描く様子をもう一度見る
          </Button>
          <Button onClick={() => setLarge(canvas.current?.toDataURL())}>拡大する</Button>
        </div>
      )}
      {large !== undefined && (
        <Enlarged src={large} alt={`反復 ${seen} の絵`} onClose={() => setLarge(undefined)} />
      )}
    </div>
  );
}

/** Who is at work on what, and since when. How long it will still take is not known (P6). */
function Doing({ progress }: { progress: Progress }) {
  const since = progress.phaseSince;
  const [, setSecond] = useState(0);
  useEffect(() => {
    if (since === undefined) return;
    const timer = setInterval(() => setSecond((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return (
    <p class="doing">
      {workText(progress)}
      {since !== undefined && (
        <span class="meta">（{sinceText(Date.now() - Date.parse(since))}経過）</span>
      )}
    </p>
  );
}
