// The page the address asks for, and how far it was scrolled when the person left it. Runs in the
// browser.
import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import { type HistoryView, historyHref, type Route, routeOf } from "./address.ts";
import { leavePage } from "./ui.tsx";

/** How far each visit to a page was scrolled, by the id kept with it in the browser's history. */
const scrolled = new Map<string, number>();
let visit = "";
/** Where the page now shown was left, until it has scrolled there again. */
let leftAt = 0;

function enter(): void {
  const known = (history.state as { visit?: string } | null)?.visit;
  visit = known ?? `${Date.now()}-${scrolled.size}`;
  leftAt = scrolled.get(visit) ?? 0;
  scrolled.set(visit, leftAt);
  if (known === undefined) rewrite(location.hash);
}

/** Changes the address of this visit without making another one. */
function rewrite(hash: string): void {
  try {
    history.replaceState({ visit }, "", hash === "" ? "#/" : hash);
  } catch {
    // A browser may refuse too many of these at once. The page itself is not affected.
  }
}

/** Where "履歴" in the header leads: to the history as it was last shown. */
let lastHistory = "#/";
export const historyAsLeft = () => lastHistory;

/** Keeps what the history shows in its address. */
export function keepView(view: HistoryView): void {
  lastHistory = historyHref(view);
  if (location.hash !== lastHistory) rewrite(lastHistory);
}

/** The page, and a number that is another one after each move, also to the same page. */
export function useRoute(): { route: Route; move: number } {
  const [now, setNow] = useState(() => {
    // The pages come with their content a little later, too late for the browser to do it.
    history.scrollRestoration = "manual";
    enter();
    return { route: routeOf(location.hash), move: 0 };
  });
  useEffect(() => {
    const moved = () => {
      enter();
      leavePage();
      scrollTo(0, 0);
      setNow(({ move }) => ({ route: routeOf(location.hash), move: move + 1 }));
    };
    const onScroll = () => void scrolled.set(visit, scrollY);
    addEventListener("hashchange", moved);
    addEventListener("scroll", onScroll, { passive: true });
    return () => {
      removeEventListener("hashchange", moved);
      removeEventListener("scroll", onScroll);
    };
  }, []);
  return now;
}

/** Goes to where the page was left, once it is `ready`, when the person comes back to it. */
export function useScrollBack(ready: boolean): void {
  useLayoutEffect(() => {
    if (!ready || leftAt === 0) return;
    scrollTo(0, leftAt);
    leftAt = 0;
  }, [ready]);
}
