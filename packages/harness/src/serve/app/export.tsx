// The part of the atelier that exports a version (docs/plans/web-ui.md, P7). Runs in the browser.

import { useEffect, useRef, useState } from "preact/hooks";
import {
  ExportError,
  exportSize,
  type ImageFormat,
  isVideo,
  VIDEO_FORMATS,
  type VideoFormat,
} from "../../export-plan.ts";
import type { ExportInfo } from "../export-route.ts";
import { getJson } from "./load.ts";
import { ButtonLink, Check, Field } from "./ui.tsx";
import { VideoExport } from "./video.tsx";

const FORMAT_NOTE: Record<ImageFormat | VideoFormat, string> = {
  mp4: "描く過程の動画。音声はありません",
  gif: "描く過程の動画。MP4 を貼れない場所に。色が256色に減り、ファイルは MP4 の3〜7倍になります",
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

/** How long the choices have to rest before a picture is drawn from them. */
const REST_MS = 400;

/**
 * The picture as it would be exported. A new one is drawn only once the choices rest, and until it is
 * there the one before stays: each is drawn in a process of its own.
 */
function Preview(props: {
  src: string;
  /** The choices do not make a picture right now, as while a size is typed: this is of the ones before. */
  waiting: boolean;
}) {
  const { src, waiting } = props;
  const [next, setNext] = useState(src);
  const [shown, setShown] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (src === next) return;
    const timer = setTimeout(() => setNext(src), REST_MS);
    return () => clearTimeout(timer);
  }, [src, next]);
  const drawing = shown !== src && failed !== src;
  return (
    <figure
      class={shown?.includes("transparent=1") ? "preview checker" : "preview"}
      aria-busy={drawing}
    >
      {/* The new one is shown in the element it was loaded in: another would load, and draw, it again. */}
      {[...new Set([...(shown === undefined ? [] : [shown]), next])].map((one) => (
        <img
          key={one}
          src={one}
          alt="書き出す絵の縮小表示"
          hidden={one !== shown}
          onLoad={() => setShown(one)}
          onError={() => setFailed(one)}
        />
      ))}
      <figcaption>
        <span role="status">
          {waiting
            ? "1つ前の指定での縮小表示"
            : drawing
              ? "縮小表示を描いています"
              : failed === src
                ? "縮小表示を描けませんでした"
                : "選んだ大きさで描いてから縮めた表示"}
        </span>
      </figcaption>
    </figure>
  );
}

export function ExportPanel(props: {
  run: string;
  version: number;
  open: boolean;
  /** Whether this is what the page is for now: not while a question waits for the person. */
  main: boolean;
}) {
  const [format, setFormat] = useState<ImageFormat | VideoFormat>("png");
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
  const drawable = useRef<string | undefined>(undefined);
  // Someone who comes to export goes to it, once its place on the page is known.
  const box = useRef<HTMLDetailsElement>(null);
  const known = info !== undefined;
  useEffect(() => {
    if (!props.open || !known) return;
    box.current?.scrollIntoView({ block: "start" });
    box.current?.querySelector("summary")?.focus({ preventScroll: true });
  }, [known]);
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
  if (ready) drawable.current = `${base}/preview?${query.toString()}`;
  const toggleTransparent = (on: boolean) => {
    setTransparent(on);
    setOmit(on && omit.length === 0 ? firstOmit(info.layers) : []);
    if (on && format === "jpeg") setFormat("png");
  };
  const image = (
    <>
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
      {open && drawable.current !== undefined && (
        <Preview src={drawable.current} waiting={!ready} />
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
    </>
  );
  return (
    <details
      ref={box}
      class="export panel"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>反復 {props.version} を書き出す</summary>
      <fieldset>
        <legend>形式</legend>
        {[...info.formats, ...VIDEO_FORMATS].map((f) => (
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
      {isVideo(format) ? (
        <VideoExport
          base={base}
          canvas={info.canvas}
          format={format}
          version={props.version}
          main={props.main}
        />
      ) : (
        image
      )}
    </details>
  );
}
