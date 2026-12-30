// The pages of gaka serve (docs/plans/web-ui.md): the header they share, and the page the address
// asks for, each in a file of its own. Runs in the browser.

import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { Route } from "./address.ts";
import { Atelier, Latest } from "./atelier.tsx";
import { Compare } from "./compare.tsx";
import { ExampleDetail, Examples } from "./examples.tsx";
import { History } from "./history.tsx";
import { postJson } from "./load.ts";
import { type Connection, followConnection } from "./poll.ts";
import { historyAsLeft, useRoute } from "./route.ts";
import { Start } from "./start.tsx";
import { Button } from "./ui.tsx";

/** Says that the server is gone, for as long as it is: the pages then show what they last got. */
function ConnectionLine() {
  const [c, setC] = useState<Connection>({ lost: false });
  useEffect(() => followConnection(setC), []);
  if (!c.lost) return null;
  return (
    <p class="lost" role="alert">
      サーバーに接続できません。gaka serve が動いているか確かめてください。
      {c.last !== undefined &&
        `最後に取得した時刻: ${c.last.toLocaleTimeString("ja-JP", { hour12: false })}`}
    </p>
  );
}

/** The pages in the header. A page reached from another one counts as part of it. */
const NAV: { href: string; name: string; pages: Route["page"][] }[] = [
  { href: "#/", name: "履歴", pages: ["history", "atelier", "latest", "compare"] },
  { href: "#/start", name: "描き始める", pages: ["start"] },
  { href: "#/examples", name: "作例", pages: ["examples", "example"] },
];

function App() {
  const { route, move } = useRoute();
  return (
    <>
      <header class="top">
        <a href="#/" class="home">
          Gaka
        </a>
        <nav aria-label="画面">
          {NAV.map(({ href, name, pages }) => (
            <a
              key={href}
              // From another page back to the history as it was; from the history itself to all of it.
              href={href === "#/" && route.page !== "history" ? historyAsLeft() : href}
              {...(pages.includes(route.page)
                ? { "aria-current": route.page === pages[0] ? "page" : "true" }
                : {})}
            >
              {name}
            </a>
          ))}
        </nav>
        <span class="meta">この PC 内だけで動作しています</span>
        <UiFeedbackForm />
      </header>
      <ConnectionLine />
      <main>
        {route.page === "atelier" && (
          <Atelier key={route.run} run={route.run} exporting={route.exporting} />
        )}
        {route.page === "latest" && <Latest />}
        {route.page === "compare" && <Compare key={route.runs.join("/")} runs={route.runs} />}
        {route.page === "history" && <History key={move} view={route.view} />}
        {route.page === "examples" && <Examples />}
        {route.page === "example" && <ExampleDetail key={route.id} id={route.id} />}
        {route.page === "start" && (
          <Start
            key={`${route.example ?? ""}/${route.from?.run ?? ""}/${route.from?.iteration ?? ""}`}
            {...(route.example !== undefined ? { example: route.example } : {})}
            {...(route.from !== undefined ? { from: route.from } : {})}
          />
        )}
      </main>
    </>
  );
}

/** What a person thinks of these pages, kept apart from the paintings' feedback. */
function UiFeedbackForm() {
  const [note, setNote] = useState("");
  const [status, setStatus] = useState("");
  const send = async () => {
    const r = await postJson("/api/ui-feedback", { note, page: location.hash });
    setStatus(r.ok ? "保存しました。ありがとうございます" : `保存できませんでした（${r.error}）`);
    if (r.ok) setNote("");
  };
  return (
    <details class="ui-feedback">
      <summary>画面への意見</summary>
      <p class="meta">絵の評価とは分けて、この PC の runs フォルダに保存します。</p>
      <textarea
        value={note}
        maxLength={1000}
        aria-label="画面への意見"
        onInput={(e) => setNote(e.currentTarget.value)}
      />
      <Button disabled={note.trim() === ""} onClick={send}>
        保存
      </Button>
      <p aria-live="polite" class="meta">
        {status}
      </p>
    </details>
  );
}

const root = document.getElementById("app");
if (root !== null) render(<App />, root);
