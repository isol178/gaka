// Which page the address asks for. Runs in the browser.

import { useEffect, useState } from "preact/hooks";
import { leavePage } from "./ui.tsx";

/** The page the address asks for. */
export type Route =
  | { page: "history" }
  | { page: "atelier"; run: string; exporting: boolean }
  | { page: "compare"; runs: [string, string] }
  | { page: "examples" }
  | { page: "example"; id: string }
  | { page: "start"; example?: string; from?: { run: string; iteration: number } };

function routeOf(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  if (parts[0] === "runs" && parts[1])
    return { page: "atelier", run: parts[1], exporting: parts[2] === "export" };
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
  return { page: "history" };
}

export const runHref = (name: string) => `#/runs/${encodeURIComponent(name)}`;

export function useRoute(): Route {
  const [route, setRoute] = useState(() => routeOf(location.hash));
  useEffect(() => {
    const onChange = () => {
      leavePage();
      setRoute(routeOf(location.hash));
    };
    addEventListener("hashchange", onChange);
    return () => removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
