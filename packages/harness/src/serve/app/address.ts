// What the addresses of the pages mean. No Preact here, so that it can be tested without a browser.

/** What the history shows of its runs, and which are chosen to compare: names, two at most. */
export interface HistoryView {
  text: string;
  model: string;
  state: string;
  picked: string[];
}

/** The page the address asks for. */
export type Route =
  | { page: "history"; view: HistoryView }
  | { page: "atelier"; run: string; exporting: boolean }
  /** The atelier of whichever run changed last: what gaka watch opens. */
  | { page: "latest" }
  | { page: "compare"; runs: [string, string] }
  | { page: "examples" }
  | { page: "example"; id: string }
  | { page: "start"; example?: string; from?: { run: string; iteration: number } };

/** A part of an address as it was before it was written into one; an odd one stays as it is. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function routeOf(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?", 2);
  const parts = path.split("/").map(decoded);
  if (parts[0] === "runs" && parts[1])
    return { page: "atelier", run: parts[1], exporting: parts[2] === "export" };
  if (parts[0] === "latest") return { page: "latest" };
  if (parts[0] === "examples")
    return parts[1] ? { page: "example", id: parts[1] } : { page: "examples" };
  if (parts[0] === "start") {
    if (parts[1] === "example" && parts[2]) return { page: "start", example: parts[2] };
    const iteration = Number(parts[3]);
    if (parts[1] === "from" && parts[2] && Number.isInteger(iteration))
      return { page: "start", from: { run: parts[2], iteration } };
    return { page: "start" };
  }
  if (parts[0] === "compare" && parts[1] && parts[2])
    return { page: "compare", runs: [parts[1], parts[2]] };
  const q = new URLSearchParams(query);
  const of = (name: string) => q.get(name) ?? "";
  return {
    page: "history",
    view: {
      text: of("text"),
      model: of("model"),
      state: of("state"),
      picked: [...new Set(q.getAll("pick"))].slice(0, 2),
    },
  };
}

export const runHref = (name: string) => `#/runs/${encodeURIComponent(name)}`;

export const compareHref = (runs: string[]) =>
  `#/compare/${runs.map(encodeURIComponent).join("/")}`;

/** The address of the history as it is shown, so that going back to it shows the same again. */
export function historyHref({ picked, ...filter }: HistoryView): string {
  const q = new URLSearchParams(Object.entries(filter).filter(([, value]) => value !== ""));
  for (const name of picked) q.append("pick", name);
  return q.size === 0 ? "#/" : `#/?${q}`;
}
