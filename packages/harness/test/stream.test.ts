import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderPainting } from "@gaka/renderer/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AnthropicAdapter,
  completePartialJson,
  type LatestRender,
  partialPainting,
  progressWriter,
  runSession,
  ScriptedAdapter,
  type SessionConfig,
  type SessionEvent,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("completePartialJson", () => {
  it("cuts after the last whole op and closes what is still open", () => {
    const text =
      'Here it is:\n```json\n{"version":"0.1","layers":[{"id":"sky","ops":[{"op":"fill","color":"#112233"},{"op":"gla';
    expect(completePartialJson(text)).toEqual({
      version: "0.1",
      layers: [{ id: "sky", ops: [{ op: "fill", color: "#112233" }] }],
    });
  });

  it("waits until an op has closed, and never cuts inside a region's points", () => {
    expect(completePartialJson('{"version":"0.1","layers":[{"id":"sky","ops":[{"op":')).toBe(
      undefined,
    );
    expect(
      completePartialJson('{"regions":{"r":{"points":[{"x":0,"y":0},{"x":1,"y":0}'),
    ).toBeUndefined();
  });

  it("is not fooled by brackets and quotes inside strings", () => {
    const text =
      '{"layers":[{"id":"a","ops":[{"op":"fill","note":"x}]\\" {[","color":"#000000"}],"z":"';
    expect(completePartialJson(text)).toEqual({
      layers: [{ id: "a", ops: [{ op: "fill", note: 'x}]" {[', color: "#000000" }] }],
    });
  });

  it("parses a whole reply as it is", () => {
    expect(completePartialJson('pre {"a":[1,{"b":"}"}]} post')).toEqual({ a: [1, { b: "}" }] });
  });
});

describe("partialPainting with scripts", () => {
  const fill = { op: "fill", color: "#112233" };
  const noise = { op: "noise", strength: 0.2 };
  const script = { op: "script", code: ["return [];"], palette: ["#ffffff"] };
  const text = (ops: object[]) => JSON.stringify({ layers: [{ id: "a", ops }] });
  const shown = (ops: object[], scripts = true) =>
    partialPainting(text(ops), CANVAS, undefined, scripts)?.painting;

  it("goes on past a script that has not run, which draws nothing yet", () => {
    const p = shown([fill, script, fill, noise]);
    expect(p?.layers[0].ops).toHaveLength(4);
    const same = shown([fill, fill, fill, noise]);
    if (!p || !same) throw new Error("nothing to show");
    expect(renderPainting(p).pixelHash).toBe(renderPainting(same).pixelHash);
  });

  it("does not show lines the model made up", () => {
    const p = shown([fill, { ...script, drawn: [[0, 0, 0, 0.5, 1, 1, 0.5]] }]);
    expect(JSON.stringify(p)).not.toContain("0.5");
  });

  it("stops at a script when scripts are off", () => {
    expect(shown([fill, script, fill], false)?.layers[0].ops).toHaveLength(1);
  });
});

describe("partialPainting", () => {
  const reply = cassette("landscape-planned").painter[1]?.text ?? "";

  it("only grows while the reply arrives, and ends on the finished painting", () => {
    let last = 0;
    let lastPainting: ReturnType<typeof partialPainting>;
    for (let n = 1; n <= reply.length; n++) {
      const p = partialPainting(reply.slice(0, n), CANVAS);
      if (p === undefined) {
        expect(last).toBe(0);
        continue;
      }
      expect(p.ops).toBeGreaterThanOrEqual(last);
      last = p.ops;
      lastPainting = p;
    }
    expect(last).toBeGreaterThan(1);
    const finished = JSON.parse(reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1));
    expect(lastPainting?.painting.layers).toEqual(finished.layers);
    expect(renderPainting(lastPainting?.painting ?? finished).pixelHash).toBe(
      renderPainting({ ...finished, canvas: CANVAS }).pixelHash,
    );
  });

  it("previews a layer replacement over the painting being revised", () => {
    const base = partialPainting(reply, CANVAS)?.painting;
    if (base === undefined) throw new Error("no base painting");
    const layer = base.layers[1];
    if (layer === undefined) throw new Error("no second layer");
    const text = JSON.stringify({ layer: { id: layer.id, ops: [...layer.ops, ...layer.ops] } });
    const cut = text.slice(0, text.indexOf("}", text.indexOf('"ops"')) + 1);
    const p = partialPainting(cut, CANVAS, base);
    expect(p?.changed).toEqual([layer.id]);
    expect(p?.ops).toBe(1);
    expect(p?.painting.layers.map((l) => l.id)).toEqual(base.layers.map((l) => l.id));
    expect(p?.painting.layers[0]).toEqual(base.layers[0]);
  });

  it("previews several replaced layers, one after the other", () => {
    const base = partialPainting(reply, CANVAS)?.painting;
    if (base === undefined) throw new Error("no base painting");
    const [first, , third] = base.layers;
    if (first === undefined || third === undefined) throw new Error("expected three layers");
    const text = JSON.stringify({ layers: [third, first] });
    const early = partialPainting(text.slice(0, text.indexOf(`"id":"${first.id}"`)), CANVAS, base);
    expect(early?.changed).toEqual([third.id]);
    const whole = partialPainting(text, CANVAS, base);
    expect(whole?.changed).toEqual([third.id, first.id]);
    expect(whole?.ops).toBe(third.ops.length + first.ops.length);
    expect(whole?.painting).toEqual(base);
  });

  it("previews ops in a region the reply adds, but not a reply that changes an existing one", () => {
    const base = partialPainting(reply, CANVAS)?.painting;
    if (base === undefined) throw new Error("no base painting");
    const text = (name: string) =>
      `{"regions":{"${name}":{"x":0,"y":0.1,"w":1,"h":0.2}},"layers":[{"id":"sky","ops":[{"op":"fill","region":"${name}","color":"#112233"},{"op":"gl`;
    const p = partialPainting(text("band"), CANVAS, base);
    expect(p?.ops).toBe(1);
    expect(p?.painting.regions).toHaveProperty("band");
    expect(partialPainting(text("lake"), CANVAS, base)).toBeUndefined();
  });

  it("stops at an op the schema rejects", () => {
    const text =
      '{"layers":[{"id":"sky","ops":[{"op":"fill","color":"#112233"},{"op":"fill","color":"blue"},{"op":"fill","color":"#000000"}]}]}';
    expect(partialPainting(text, CANVAS)?.ops).toBe(1);
  });
});

const BASE: Omit<SessionConfig, "painter" | "critic" | "planner"> = {
  brief: "A quiet mountain lake at dawn",
  canvas: CANVAS,
  maxIterations: 4,
  maxRetries: 2,
  observation: "B",
  imageTokenBudget: 10_000,
};

function run(streamChunkChars: number | undefined, extra: Partial<SessionConfig> = {}) {
  const c = cassette("landscape-planned");
  const opts = streamChunkChars === undefined ? {} : { streamChunkChars };
  return runSession({
    ...BASE,
    planner: new ScriptedAdapter(profile("scripted"), c.planner ?? [], opts),
    painter: new ScriptedAdapter(profile("scripted"), c.painter, opts),
    critic: new ScriptedAdapter(profile("scripted"), c.critic, opts),
    ...extra,
  });
}

describe("streaming in a session", () => {
  it("sends growing strokes that end on the painted picture, and records the same session", async () => {
    const events: SessionEvent[] = [];
    const streamed = await run(16, { onEvent: (e) => events.push(e) });
    const plain = await run(undefined);

    expect(streamed).toEqual(plain);
    for (const iteration of [1, 2]) {
      const strokes = events.filter(
        (e): e is Extract<SessionEvent, { type: "stroke" }> =>
          e.type === "stroke" && e.iteration === iteration,
      );
      expect(strokes.length).toBeGreaterThan(0);
      const painted = events.find((e) => e.type === "painted" && e.iteration === iteration);
      if (painted?.type !== "painted") throw new Error("no painted event");
      // The last stroke of the accepted attempt paints exactly what was then rendered.
      expect(strokes.at(-1)?.painting.layers).toEqual(painted.painting.layers);
      expect(events.indexOf(strokes.at(-1) as SessionEvent)).toBeLessThan(events.indexOf(painted));
    }
  });

  it("sends no strokes when the adapter does not stream", async () => {
    const events: SessionEvent[] = [];
    await run(undefined, { onEvent: (e) => events.push(e) });
    expect(events.some((e) => e.type === "stroke")).toBe(false);
  });

  it("writes the growing painting to latest.json for the watch page", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gaka-stream-"));
    dirs.push(dir);
    const write = progressWriter(dir);
    const partials: LatestRender[] = [];
    await run(16, {
      outDir: dir,
      onEvent: (e) => {
        write(e);
        if (e.type === "stroke") {
          partials.push(JSON.parse(readFileSync(join(dir, "latest.json"), "utf8")));
        }
      },
    });
    expect(partials.length).toBeGreaterThan(1);
    expect(partials.every((p) => p.partial === true)).toBe(true);
    const final = JSON.parse(readFileSync(join(dir, "latest.json"), "utf8")) as LatestRender;
    expect(final.partial).toBeUndefined();
  });
});

describe("AnthropicAdapter streaming", () => {
  function sse(events: [string, unknown][]): Response {
    const body = events
      .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      .join("");
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }

  it("passes text pieces to onText and returns the same response as without streaming", async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      sse([
        [
          "message_start",
          {
            type: "message_start",
            message: {
              id: "msg_1",
              type: "message",
              role: "assistant",
              model: "claude-opus-5-5",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 12, output_tokens: 1 },
            },
          },
        ],
        [
          "content_block_start",
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        ],
        [
          "content_block_delta",
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: '{"a":' } },
        ],
        [
          "content_block_delta",
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "1}" } },
        ],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        [
          "message_delta",
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 7 },
          },
        ],
        ["message_stop", { type: "message_stop" }],
      ]),
    );
    const adapter = new AnthropicAdapter(profile("claude-opus-5-5"), {
      env: { ANTHROPIC_API_KEY: "test" },
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    const pieces: string[] = [];
    const res = await adapter.complete({ system: "s", prompt: "p", onText: (d) => pieces.push(d) });

    expect(pieces).toEqual(['{"a":', "1}"]);
    expect(res).toEqual({
      text: '{"a":1}',
      stopReason: "end",
      usage: { inputTokens: 12, outputTokens: 7, imageTokens: 0 },
    });
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(body.stream).toBe(true);
    expect(body).not.toHaveProperty("onText");
  });
});
