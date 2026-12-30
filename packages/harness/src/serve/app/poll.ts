// Asking the server again and again for what a page shows (docs/plans/web-ui-refresh.md, D5). No
// Preact here, so that it can be tested without a browser.

/** How often a page asks while something is going on, and while nothing is. */
export const BUSY_MS = 1000;
export const IDLE_MS = 5000;
/** How soon it tries again after a failure. */
const RETRY_MS = 3000;

/** Whether the server answers, and when it last did. */
export interface Connection {
  lost: boolean;
  last?: Date;
}

let connection: Connection = { lost: false };
const followers = new Set<(c: Connection) => void>();

function answered(lost: boolean) {
  const changed = lost !== connection.lost;
  connection = lost ? { ...connection, lost } : { lost, last: new Date() };
  if (changed) for (const f of followers) f(connection);
}

/** Tells when the server stops answering and when it does again. Returns how to stop following. */
export function followConnection(f: (c: Connection) => void): () => void {
  followers.add(f);
  f(connection);
  return () => void followers.delete(f);
}

/** An answer, with the tag of its content where the server gives one. */
export interface Answer<T> {
  etag: string | null;
  read: () => Promise<T>;
}

/**
 * Fetches JSON. The browser keeps what has a tag and only asks whether it changed, so an answer that
 * is the same is not sent again. Throws with the server's reason for anything but a success.
 */
export async function ask<T>(url: string): Promise<Answer<T>> {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-cache" });
  } catch (err) {
    answered(true);
    throw err;
  }
  answered(false);
  if (!res.ok) {
    // The server says why in { error } where it can; else the status is all there is.
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    throw new Error(typeof body.error === "string" ? body.error : `${res.status}`);
  }
  return { etag: res.headers.get("etag"), read: () => res.json() as Promise<T> };
}

/** The tab, as far as polling cares. */
export interface Tab {
  hidden: () => boolean;
  /** Calls back each time the tab is shown again; returns how to stop. */
  onShown: (f: () => void) => () => void;
}

const browserTab: Tab = {
  hidden: () => document.hidden,
  onShown: (f) => {
    const changed = () => {
      if (!document.hidden) f();
    };
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  },
};

/**
 * Asks for a URL until `next` gives no time for the value it got. `onValue` is called only when the
 * answer changed, or came back after a failure. While the tab is hidden nothing is asked, and once it
 * is shown again what is due is asked at once. Returns how to stop.
 */
export function poll<T>(
  url: string,
  next: (value: T) => number | undefined,
  {
    onValue,
    onError,
    retryMs = RETRY_MS,
  }: { onValue: (value: T) => void; onError: (error: string) => void; retryMs?: number },
  tab: Tab = browserTab,
): () => void {
  let stopped = false;
  let failed = false;
  /** Due, but the tab was hidden. */
  let waiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: { etag: string | null; value: T } | undefined;
  const again = (ms: number | undefined) => {
    if (ms !== undefined) timer = setTimeout(due, ms);
  };
  const due = () => {
    if (tab.hidden()) waiting = true;
    else void tick();
  };
  const tick = async () => {
    try {
      const { etag, read } = await ask<T>(url);
      const same = last !== undefined && etag !== null && last.etag === etag;
      const now = same && last !== undefined ? last : { etag, value: await read() };
      if (stopped) return;
      last = now;
      if (!same || failed) onValue(now.value);
      failed = false;
      again(next(now.value));
    } catch (err) {
      if (stopped) return;
      failed = true;
      onError(err instanceof Error ? err.message : String(err));
      again(retryMs);
    }
  };
  const forget = tab.onShown(() => {
    if (!waiting) return;
    waiting = false;
    void tick();
  });
  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
    forget();
  };
}
