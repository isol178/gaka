import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUSY_MS,
  type Connection,
  followConnection,
  IDLE_MS,
  poll,
  type Tab,
} from "../src/serve/app/poll.ts";

type Reply = { etag?: string; value?: unknown; status?: number } | Error;

/** A server that gives these replies, the last one again and again. */
function server(...replies: Reply[]) {
  const asked = vi.fn(async (_url: string) => {
    const r = replies.length > 1 ? replies.shift() : replies[0];
    if (r === undefined || r instanceof Error) throw r ?? new Error("no reply");
    return new Response(JSON.stringify(r.value ?? null), {
      status: r.status ?? 200,
      headers: r.etag !== undefined ? { etag: r.etag } : {},
    });
  });
  vi.stubGlobal("fetch", asked);
  return asked;
}

function tab() {
  let hidden = false;
  let shown = () => {};
  const it: Tab = {
    hidden: () => hidden,
    onShown: (f) => {
      shown = f;
      return () => {
        shown = () => {};
      };
    },
  };
  return {
    it,
    hide: () => {
      hidden = true;
    },
    show: () => {
      hidden = false;
      shown();
    },
  };
}

/** Polls and keeps what the page would show. */
function page(next: (v: { busy: boolean }) => number | undefined, t = tab()) {
  const values: unknown[] = [];
  const errors: string[] = [];
  const stop = poll<{ busy: boolean }>(
    "/x",
    next,
    { onValue: (v) => values.push(v), onError: (e) => errors.push(e) },
    t.it,
  );
  return { values, errors, stop, tab: t };
}
const pace = (v: { busy: boolean }) => (v.busy ? BUSY_MS : IDLE_MS);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("poll", () => {
  it("gives a value only when it changed", async () => {
    const [a, b] = [{ busy: true }, { busy: false }];
    const same = { etag: '"a"', value: a };
    const asked = server(same, same, same, { etag: '"b"', value: b });
    const p = page(pace);
    await pass(2 * BUSY_MS + 10);
    expect(asked).toHaveBeenCalledTimes(3);
    expect(p.values).toEqual([a]);
    await pass(BUSY_MS);
    expect(p.values).toEqual([a, b]);
    p.stop();
  });

  it("asks less often while nothing is going on, and not at all when told so", async () => {
    const asked = server({ etag: '"a"', value: { busy: false } });
    const p = page(pace);
    await pass(IDLE_MS - 10);
    expect(asked).toHaveBeenCalledTimes(1);
    await pass(20);
    expect(asked).toHaveBeenCalledTimes(2);
    p.stop();
    const once = page(() => undefined);
    await pass(10 * IDLE_MS);
    expect(asked).toHaveBeenCalledTimes(3);
    once.stop();
  });

  it("asks again as soon as told to for what is not there yet", async () => {
    const asked = server({ status: 404 }, { status: 404 }, { value: { busy: true } });
    const onValue = vi.fn();
    const stop = poll(
      "/x",
      () => undefined,
      { onValue, onError: () => {}, retryMs: 700 },
      tab().it,
    );
    await pass(1410);
    expect(asked).toHaveBeenCalledTimes(3);
    expect(onValue).toHaveBeenCalledOnce();
    stop();
  });

  it("waits while the tab is hidden, and asks at once when it is shown again", async () => {
    const asked = server({ etag: '"a"', value: { busy: true } });
    const p = page(pace);
    await pass(10);
    p.tab.hide();
    await pass(20 * BUSY_MS);
    expect(asked).toHaveBeenCalledTimes(1);
    p.tab.show();
    await pass(10);
    expect(asked).toHaveBeenCalledTimes(2);
    // Shown again when nothing was due: no question on top.
    p.tab.show();
    await pass(10);
    expect(asked).toHaveBeenCalledTimes(2);
    p.stop();
    await pass(20 * BUSY_MS);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("says when the server is gone, and takes it back once it answers the same again", async () => {
    const same = { etag: '"a"', value: { busy: true } };
    server(same, new TypeError("Failed to fetch"), same);
    const seen: Connection[] = [];
    const unfollow = followConnection((c) => seen.push(c));
    const p = page(pace);
    await pass(BUSY_MS + 10);
    expect(p.errors).toEqual(["Failed to fetch"]);
    expect(seen.at(-1)).toMatchObject({ lost: true, last: expect.any(Date) });
    await pass(5000);
    // The page shows an error until it gets a value, so the same one counts here.
    expect(p.values).toHaveLength(2);
    expect(seen.at(-1)?.lost).toBe(false);
    unfollow();
    p.stop();
  });

  it("gives the server's reason, which is no lost connection", async () => {
    server({ status: 404, value: { error: "実行が見つかりません" } });
    const seen: Connection[] = [];
    const unfollow = followConnection((c) => seen.push(c));
    const p = page(pace);
    await pass(10);
    expect(p.errors).toEqual(["実行が見つかりません"]);
    expect(seen.at(-1)?.lost).toBe(false);
    unfollow();
    p.stop();
  });
});
