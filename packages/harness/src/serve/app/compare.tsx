// Two runs side by side. Runs in the browser.

import { useEffect } from "preact/hooks";
import type { RunDetail } from "../runs.ts";
import { fileUrl, usePolled, whileRunning } from "./load.ts";
import { stateLabel, usd } from "./model.ts";
import { Picture } from "./picture.tsx";
import { runHref } from "./route.ts";
import { Failed, Loading, Title } from "./ui.tsx";

export function Compare(props: { runs: [string, string] }) {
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
