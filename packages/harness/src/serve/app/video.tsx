// The part of the export panel for a video of how a version was painted
// (docs/plans/web-ui-refresh.md, P8). Runs in the browser.

import { useEffect, useRef, useState } from "preact/hooks";
import { VIDEO_LONG_SIDE, type VideoFormat, videoSize } from "../../export-plan.ts";
import type { VideoInfo } from "../video-route.ts";
import { makeVideo, once, usePolled } from "./load.ts";
import { Button, ButtonLink, Check, Failed, Field } from "./ui.tsx";

const LONG_SIDES = [VIDEO_LONG_SIDE, 1024];

/** Seconds as a person says them: a tenth more or less says nothing. */
const long = (seconds: number) => `約${Math.max(1, Math.round(seconds))}秒`;

const fileSize = (bytes: number) =>
  bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;

type Making =
  | { at: "going"; what: string; percent?: number }
  | { at: "made"; what: string; url: string; bytes: number }
  | { at: "failed"; error: string };

export function VideoExport(props: {
  /** The address of the version. */
  base: string;
  canvas: { width: number; height: number };
  format: VideoFormat;
  version: number;
  main: boolean;
}) {
  const { base, canvas, format, version } = props;
  const { value: info, error } = usePolled<VideoInfo>(`${base}/video-info`, once);
  const [longSide, setLongSide] = useState(VIDEO_LONG_SIDE);
  const [whole, setWhole] = useState(false);
  const [making, setMaking] = useState<Making | undefined>(undefined);
  const stop = useRef<AbortController | undefined>(undefined);
  // Left, the panel no longer wants the file: the server stops and leaves nothing of it.
  useEffect(() => () => stop.current?.abort(), []);
  if (error !== undefined && info === undefined)
    return <Failed>動画の長さを調べられません（{error}）</Failed>;
  if (info === undefined)
    return (
      <p class="meta" role="status">
        長さを調べています
      </p>
    );
  if (!info.ready)
    return (
      <p class="warn">
        動画と GIF の書き出しには ffmpeg が必要です。Mac では、ターミナルで{" "}
        <code>brew install ffmpeg</code> を実行してから、このページを読み込み直してください。
      </p>
    );
  const own = Math.max(canvas.width, canvas.height);
  const sides = [...LONG_SIDES.filter((s) => s < own), own];
  const side = sides.includes(longSide) ? longSide : own;
  const size = videoSize(canvas, side);
  const all = whole ? info.whole : undefined;
  const going = making?.at === "going";
  const make = async () => {
    const gone = new AbortController();
    stop.current = gone;
    const what = `反復 ${version} ${all === undefined ? "" : "まで"}の ${format.toUpperCase()}`;
    setMaking({ at: "going", what });
    const query = new URLSearchParams({ format, "long-side": String(side) });
    if (all !== undefined) query.set("whole", "1");
    const last = await makeVideo(
      `${base}/video?${query}`,
      (percent) => setMaking({ at: "going", what, percent }),
      gone.signal,
    );
    // Stopped by the person, or the panel is gone: there is nothing to say.
    if (gone.signal.aborted) return;
    setMaking("error" in last ? { at: "failed", ...last } : { at: "made", what, ...last });
  };
  const cancel = () => {
    stop.current?.abort();
    setMaking(undefined);
  };
  return (
    <>
      <Field label="大きさ">
        <select value={side} onChange={(e) => setLongSide(Number(e.currentTarget.value))}>
          {sides.map((s) => (
            <option key={s} value={s}>
              {s === own ? `絵と同じ（長い辺 ${s}px）` : `長い辺 ${s}px`}
            </option>
          ))}
        </select>
      </Field>
      {info.whole !== undefined && (
        <fieldset>
          <legend>範囲</legend>
          <Check name="range" checked={!whole} onChange={() => setWhole(false)}>
            この版だけ
          </Check>
          <Check name="range" checked={whole} onChange={() => setWhole(true)}>
            最初の版からここまで
          </Check>
          {whole && (
            <p class="meta">
              {info.whole.versions} つの版を続けて見せ、描き直したレイヤーだけを描き足します。
            </p>
          )}
        </fieldset>
      )}
      <p class="meta" aria-live="polite">
        できあがる動画: {long(all?.seconds ?? info.seconds)}、{size.width}×{size.height}px
      </p>
      {going ? (
        <Progress {...making} onCancel={cancel} />
      ) : (
        <Button {...(props.main ? { kind: "main" as const } : {})} onClick={make}>
          書き出す
        </Button>
      )}
      {making?.at === "failed" && <Failed>書き出せませんでした（{making.error}）</Failed>}
      {making?.at === "made" && <Made key={making.url} {...making} />}
    </>
  );
}

function Progress(props: { what: string; percent?: number; onCancel: () => void }) {
  const { what, percent } = props;
  const button = useRef<HTMLDivElement>(null);
  // The button that was pressed is gone: the focus goes to the one in its place.
  useEffect(() => button.current?.querySelector("button")?.focus({ preventScroll: true }), []);
  const say =
    percent === undefined
      ? "準備しています"
      : percent < 100
        ? "描いています"
        : "ファイルにまとめています";
  return (
    <div class="making">
      <p role="status">
        {what}: {say}
      </p>
      <progress
        max={100}
        {...(percent === undefined ? {} : { value: percent })}
        aria-label={`${what} の進み具合`}
      />
      <div ref={button}>
        <Button onClick={props.onCancel}>取り消す</Button>
      </div>
    </div>
  );
}

/** The file is saved at once, as the person asked for it; the link is for when the browser did not. */
function Made(props: { what: string; url: string; bytes: number }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const link = box.current?.querySelector("a");
    link?.click();
    link?.focus({ preventScroll: true });
  }, []);
  return (
    <div class="making" ref={box}>
      <p role="status">
        {props.what} ができました（{fileSize(props.bytes)}）
      </p>
      <div>
        <ButtonLink href={props.url} download>
          もう一度保存する
        </ButtonLink>
      </div>
    </div>
  );
}
