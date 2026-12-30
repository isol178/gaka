// Getting what the pages show from the server, and the addresses of the pictures. Runs in the browser.

import { useEffect, useState } from "preact/hooks";
import type { ImageSize } from "../image-size.ts";
import type { RunDetail } from "../runs.ts";
import { ask, BUSY_MS, poll } from "./poll.ts";

export const iterFile = (index: number) => `iter-${String(index).padStart(2, "0")}`;

export const fileUrl = (run: string, file: string) =>
  `/runs/${encodeURIComponent(run)}/${encodeURIComponent(file)}`;

/** A small picture of a run's PNG, for lists. Where it is shown large, the page uses the whole one. */
export const smallUrl = (run: string, file: string, size: ImageSize) =>
  `${fileUrl(run, file)}?size=${size}`;

export const getJson = async <T>(url: string): Promise<T> => (await ask<T>(url)).read();

/** Sends JSON, and says why when the server does not take it. */
export async function postJson(
  url: string,
  body: unknown,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: error ?? `${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** What the lists gave last, so that a page the person comes back to is there at once. */
const kept = new Map<string, unknown>();

/**
 * What a URL gives, asked for again after the time `next` says, if any; the last good value stays when
 * that fails. With `keep` it begins with what the URL gave last, until the server has answered.
 */
export function usePolled<T>(
  url: string,
  next: (value: T) => number | undefined,
  { keep = false }: { keep?: boolean } = {},
): { value?: T; error?: string } {
  const [state, setState] = useState<{ value?: T; error?: string }>(() =>
    keep && kept.has(url) ? { value: kept.get(url) as T } : {},
  );
  useEffect(
    () =>
      poll<T>(url, next, {
        onValue: (value) => {
          if (keep) kept.set(url, value);
          setState({ value });
        },
        onError: (error) => setState((s) => (s.error === error ? s : { ...s, error })),
      }),
    [url],
  );
  return state;
}

/** For what is read once. */
export const once = () => undefined;

export const whileRunning = (d: RunDetail) => (d.summary.running ? BUSY_MS : undefined);
