// The worked examples of briefs, each a real run (docs/plans/web-ui.md, P4). Runs in the browser.

import type { Painting } from "@gaka/dsl";
import { useEffect, useState } from "preact/hooks";
import type { Example } from "../../examples.ts";
import { EXAMPLE_CATEGORIES, paintCommand } from "../../examples-plan.ts";
import { versionLabel } from "../../version.ts";
import { CARD } from "../image-size.ts";
import { getJson, once, usePolled } from "./load.ts";
import { usd } from "./model.ts";
import { Picture } from "./picture.tsx";
import { useScrollBack } from "./route.ts";
import { Button, ButtonLink, Failed, Field, Loading, ratioOf, Title } from "./ui.tsx";

export type ExampleCard = Omit<Example, "painting" | "drawnSha256" | "earlier">;

interface ExampleList {
  examples: ExampleCard[];
  errors: { file: string; error: string }[];
}

const exampleHref = (id: string) => `#/examples/${encodeURIComponent(id)}`;

const exampleUrl = (id: string, what: string) => `/api/examples/${encodeURIComponent(id)}/${what}`;

/** What an example is, what drew it and what it cost. */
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
export function Examples() {
  const { value, error } = usePolled<ExampleList>("/api/examples", once, { keep: true });
  useScrollBack(value !== undefined);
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
        <ul class="wall examples">
          {value.examples.map((e) => {
            const ratio = ratioOf(e.canvas);
            return (
              <li key={e.id} style={{ "--ratio": ratio.toFixed(4) }}>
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
                <p class="brief">{e.brief}</p>
                <p class="meta">
                  {EXAMPLE_CATEGORIES[e.category]}
                  {!e.unmetered && `・費用の目安 ${usd(e.costUsd)}`}
                </p>
                <p class="buttons">
                  <ButtonLink href={`#/start/example/${encodeURIComponent(e.id)}`}>
                    このお題で描き始める
                  </ButtonLink>
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** One example, large: to look at closely, to see painted, and to start from. */
export function ExampleDetail({ id }: { id: string }) {
  const { value, error } = usePolled<ExampleList>("/api/examples", once, { keep: true });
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
