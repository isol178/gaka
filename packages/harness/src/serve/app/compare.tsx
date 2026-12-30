// Two runs side by side: their paintings, and what differs between them. Runs in the browser.

import { useEffect, useState } from "preact/hooks";
import type { RunDetail } from "../runs.ts";
import { runHref } from "./address.ts";
import { fileUrl, usePolled, whileRunning } from "./load.ts";
import { compareRuns } from "./model.ts";
import { Picture } from "./picture.tsx";
import { Button, Failed, Loading, Title } from "./ui.tsx";

const NAMES = ["1枚目", "2枚目"] as const;

export function Compare(props: { runs: [string, string] }) {
  const first = useRun(props.runs[0]);
  const second = useRun(props.runs[1]);
  /** Where only one fits in the window, the one that is shown. */
  const [side, setSide] = useState(0);
  useEffect(() => {
    document.title = "比較 - Gaka";
  }, []);
  const a = first.value?.summary;
  const b = second.value?.summary;
  return (
    <section class="compare" aria-labelledby="compare-title">
      <Title id="compare-title">2件の比較</Title>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for a form. */}
      <div class="buttons switch" role="group" aria-label="見る絵">
        {NAMES.map((name, i) => (
          <Button key={name} aria-pressed={side === i} onClick={() => setSide(i)}>
            {name}
          </Button>
        ))}
      </div>
      <div class="side-by-side" data-side={side}>
        {[first, second].map(({ value, error }, i) => {
          const name = props.runs[i] ?? "";
          if (value === undefined)
            return (
              <article key={name}>
                {error === undefined ? <Loading /> : <Failed>読み込めません（{error}）</Failed>}
              </article>
            );
          const s = value.summary;
          return (
            <article key={name}>
              {s.image !== null ? (
                <Picture src={fileUrl(name, s.image)} alt={`${NAMES[i]}の絵`} size={s.imageSize} />
              ) : (
                <p class="notice">絵なし</p>
              )}
              <h2>
                <a href={runHref(name)}>
                  {NAMES[i]}: {s.brief ?? name}
                </a>
              </h2>
            </article>
          );
        })}
      </div>
      {a !== undefined && b !== undefined && <Differences {...compareRuns(a, b)} />}
    </section>
  );
}

const useRun = (name: string) =>
  usePolled<RunDetail>(`/api/runs/${encodeURIComponent(name)}`, whileRunning);

function Differences({ different, same }: ReturnType<typeof compareRuns>) {
  // The brief is with each picture already.
  const alike = same.filter((s) => s.name !== "お題");
  return (
    <>
      <h2>違うところ</h2>
      {different.length === 0 ? (
        <p>記録のある項目に違いはありません。</p>
      ) : (
        <table class="differences">
          <thead>
            <tr>
              <td />
              {NAMES.map((name) => (
                <th key={name} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {different.map(({ name, values }) => (
              <tr key={name}>
                <th scope="row">{name}</th>
                <td>{values[0]}</td>
                <td>{values[1]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {alike.length > 0 && (
        <p class="meta">同じところ: {alike.map((s) => `${s.name} ${s.value}`).join("・")}</p>
      )}
    </>
  );
}
