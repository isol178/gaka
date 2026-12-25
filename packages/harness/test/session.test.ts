import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderPainting } from "@gaka/renderer/node";
import { describe, expect, it } from "vitest";
import {
  dropUnusedRegions,
  estimateImageTokens,
  type ObservationCondition,
  painterView,
  replaceLayer,
  runSession,
  ScriptedAdapter,
  SessionError,
  type SessionLimits,
  type StartFrom,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

async function run(condition: ObservationCondition, criticProfile = "scripted", canvas = CANVAS) {
  const c = cassette("landscape-retry");
  const painter = new ScriptedAdapter(profile("scripted"), c.painter);
  const critic = new ScriptedAdapter(profile(criticProfile), c.critic);
  const record = await runSession({
    brief: "A quiet mountain lake at dawn",
    canvas,
    painter,
    critic,
    maxIterations: 4,
    maxRetries: 2,
    observation: condition,
    imageTokenBudget: 10_000,
  });
  return { record, painter, critic };
}

describe("runSession (scripted)", () => {
  it("retries malformed JSON, applies a layer replacement and stops when the critic is done", async () => {
    const { record, painter, critic } = await run("C");
    expect(record.status).toBe("done");
    expect(record.iterations).toHaveLength(2);
    expect(record.iterations[0]?.painterAttempts).toBe(2);
    expect(record.iterations[0]?.rejected[0]?.[0]).toMatch(/^invalid JSON/);
    // The retry prompt must carry the validation error back to the model.
    expect(painter.requests[1]?.prompt).toContain("Your previous reply was rejected");
    const mid = record.finalPainting?.layers.find((l) => l.id === "midground");
    expect(mid?.ops).toHaveLength(2);
    expect(record.finalScore).toBe(7.5);
    expect(painter.remaining).toBe(0);
    expect(critic.remaining).toBe(0);
  });

  it("keeps the harness-owned canvas even if the model changes it", async () => {
    const { record } = await run("B");
    expect(record.finalPainting?.canvas).toEqual(CANVAS);
  });

  it("shows the critic changed-region and focus crops only under condition C", async () => {
    const { record } = await run("C");
    expect(record.iterations[0]?.imagesShown).toEqual(["thumbnail"]);
    expect(record.iterations[1]?.imagesShown).toEqual(["thumbnail", "focus", "changed"]);
  });

  it("spends fewer image tokens with thumbnails (B) than full images (A)", async () => {
    // Use a realistic canvas: at 256px the thumbnail is the full image.
    const big = { width: 1024, height: 768, seed: 42 };
    const a = await run("A", "scripted", big);
    const b = await run("B", "scripted", big);
    expect(b.record.usage.critic.imageTokens).toBeLessThan(a.record.usage.critic.imageTokens);
  });

  it("falls back to numeric-only observation for a critic without vision", async () => {
    const { record, critic } = await run("A", "scripted-blind");
    expect(record.observation).toBe("numeric");
    expect(critic.requests.every((r) => (r.images ?? []).length === 0)).toBe(true);
    expect(critic.requests[0]?.prompt).toContain("luminance_mean");
  });

  it("drops images that exceed the image-token budget", async () => {
    const c = cassette("landscape-retry");
    const record = await runSession({
      brief: "x",
      canvas: CANVAS,
      painter: new ScriptedAdapter(profile("scripted"), c.painter),
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      maxIterations: 4,
      maxRetries: 2,
      observation: "A",
      imageTokenBudget: 10,
    });
    expect(record.iterations[0]?.imagesShown).toEqual([]);
    expect(record.iterations[0]?.imagesDropped).toEqual(["full"]);
  });

  it("gives up with invalid_output when retries are exhausted", async () => {
    const bad = { text: "not json" };
    const record = await runSession({
      brief: "x",
      canvas: CANVAS,
      painter: new ScriptedAdapter(profile("scripted"), [bad, bad]),
      critic: new ScriptedAdapter(profile("scripted"), []),
      maxIterations: 3,
      maxRetries: 1,
      observation: "B",
      imageTokenBudget: 0,
    });
    expect(record.status).toBe("invalid_output");
    expect(record.iterations).toHaveLength(0);
  });
});

describe("replaceLayer", () => {
  it("replaces by id and appends unknown ids", () => {
    const p = {
      version: "0.1" as const,
      canvas: CANVAS,
      layers: [{ id: "a", ops: [] }] as [{ id: string; ops: [] }],
    };
    expect(
      replaceLayer(p, { id: "a", ops: [{ op: "noise", strength: 0.1 }] }).layers[0]?.ops,
    ).toHaveLength(1);
    expect(replaceLayer(p, { id: "b", ops: [] }).layers.map((l) => l.id)).toEqual(["a", "b"]);
  });
});

describe("what the Painter sees", () => {
  it("gets the current painting at full size on revisions, retries included", async () => {
    const c = cassette("landscape-multi-layer");
    const painter = new ScriptedAdapter(profile("scripted"), c.painter);
    const record = await runSession({
      brief: "b",
      canvas: CANVAS,
      painter,
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      maxIterations: 2,
      maxRetries: 1,
      observation: "B",
      imageTokenBudget: 10_000,
    });
    const [first, ...revisions] = painter.requests;
    expect(first?.images).toBeUndefined();
    expect(first?.prompt).not.toContain("attached image");
    expect(revisions).toHaveLength(2);
    const before = record.iterations[0]?.painting;
    if (before === undefined) throw new Error("no first painting");
    for (const r of revisions) {
      expect(r.images?.map((im) => im.label)).toEqual(["current"]);
      expect(r.images?.[0]?.png.equals(renderPainting(before).png)).toBe(true);
      expect(r.prompt).toContain("The attached image is this painting as it looks now.");
    }
    expect(record.usage.painter.imageTokens).toBeGreaterThan(0);
    expect(record.iterations.map((it) => it.painterImages)).toEqual([undefined, ["current"]]);
  });

  it("gets no image when it cannot see or the budget is too small", () => {
    const png = renderPainting({ version: "0.1", canvas: CANVAS, layers: [{ id: "a", ops: [] }] });
    expect(painterView(png.png, profile("scripted"), 10_000)).toHaveLength(1);
    expect(painterView(png.png, profile("scripted-blind"), 10_000)).toEqual([]);
    expect(painterView(png.png, profile("scripted"), 1)).toEqual([]);
  });

  it("gets a reduced image when the full one does not fit the budget", () => {
    const canvas = { width: 1200, height: 800, seed: 1 };
    const { png } = renderPainting({ version: "0.1", canvas, layers: [{ id: "a", ops: [] }] });
    const [view, ...rest] = painterView(png, profile("scripted"), 500);
    expect(rest).toEqual([]);
    expect(view?.label).toBe("current-reduced");
    const tokens = estimateImageTokens(profile("scripted"), view?.png ?? png);
    expect(tokens).toBeLessThanOrEqual(500);
    expect(tokens).toBeGreaterThan(450);
  });

  it("is shown the version it revises in every iteration, and in a branch", async () => {
    const c = cassette("landscape-multi-layer");
    const revision = (color: string) => ({
      text: JSON.stringify({
        layers: [{ id: "water", ops: [{ op: "fill", region: "lake", color }] }],
      }),
    });
    const go = async (painter: ScriptedAdapter, n: number, from?: StartFrom) =>
      runSession({
        brief: "b",
        canvas: CANVAS,
        painter,
        critic: new ScriptedAdapter(
          profile("scripted"),
          Array.from({ length: n }, () => c.critic[0] ?? { text: "" }),
        ),
        maxIterations: n,
        maxRetries: 0,
        observation: "B",
        imageTokenBudget: 10_000,
        ...(from ? { from } : {}),
      });
    const first = new ScriptedAdapter(profile("scripted"), [
      ...c.painter.slice(0, 1),
      revision("#112233"),
      revision("#445566"),
    ]);
    const record = await go(first, 3);
    const pngs = record.iterations.map((it) => renderPainting(it.painting).png);
    expect(first.requests.map((r) => r.images?.[0]?.png)).toEqual([undefined, pngs[0], pngs[1]]);

    const start = record.iterations[1]?.painting;
    if (start === undefined) throw new Error("no painting");
    const branch = new ScriptedAdapter(profile("scripted"), [revision("#778899")]);
    await go(branch, 1, { painting: start, note: "Lighter water." });
    expect(branch.requests[0]?.images?.[0]?.png).toEqual(pngs[1]);
  });
});

describe("dropUnusedRegions", () => {
  it("keeps a region that only paint inside letters uses", () => {
    const box = { x: 0, y: 0, w: 1, h: 1 };
    const cleaned = dropUnusedRegions({
      version: "0.1",
      canvas: CANVAS,
      regions: { frame: box, half: { ...box, h: 0.5 }, spare: box },
      layers: [
        {
          id: "title",
          ops: [
            {
              op: "text",
              text: "秋",
              font: "sans",
              size: 0.2,
              color: "#000000",
              region: "frame",
              paint: [{ op: "fill", color: "#0000ff", region: "half" }],
            },
          ],
        },
      ],
    });
    expect(Object.keys(cleaned.regions ?? {})).toEqual(["frame", "half"]);
  });

  it("leaves the picture as it was", async () => {
    const { record } = await run("B");
    const painting = record.finalPainting;
    if (painting === undefined) throw new Error("no painting");
    const extra = { ...painting.regions, spare: { x: 0, y: 0, w: 1, h: 1 } };
    const cleaned = dropUnusedRegions({ ...painting, regions: extra });
    expect(cleaned.regions).not.toHaveProperty("spare");
    expect(renderPainting(cleaned).pixelHash).toBe(renderPainting(painting).pixelHash);
  });
});

describe("multi-layer revisions", () => {
  const c = cassette("landscape-multi-layer");
  const revise = async (reply: unknown, limits?: SessionLimits) => {
    const painter = new ScriptedAdapter(profile("scripted"), [
      ...c.painter.slice(0, 1),
      { text: JSON.stringify(reply) },
    ]);
    return runSession({
      brief: "b",
      canvas: CANVAS,
      painter,
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      maxIterations: 2,
      maxRetries: 0,
      observation: "B",
      imageTokenBudget: 10_000,
      ...(limits ? { limits } : {}),
    });
  };
  const good = JSON.parse(c.painter[2]?.text ?? "{}") as { layers: { id: string }[] };

  it("replaces every layer in one reply and keeps the others", async () => {
    const record = await revise(good);
    expect(record.status).toBe("done");
    const [before, after] = record.iterations.map((it) => it.painting.layers);
    expect(after?.map((l) => l.id)).toEqual(before?.map((l) => l.id));
    expect(after?.[1]).toEqual(before?.[1]);
    expect([after?.[0], after?.[2]]).toEqual(good.layers);
  });

  it("names a bad layer by its place in the reply, not in the painting", async () => {
    const [sky, water] = good.layers;
    const bad = { id: "sky", ops: [{ op: "fill", color: "blue" }] };
    const painter = new ScriptedAdapter(profile("scripted"), [
      ...c.painter.slice(0, 1),
      { text: JSON.stringify({ layers: [water, bad] }) },
      { text: JSON.stringify({ layers: [water, sky] }) },
    ]);
    const record = await runSession({
      brief: "b",
      canvas: CANVAS,
      painter,
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      maxIterations: 2,
      maxRetries: 1,
      observation: "B",
      imageTokenBudget: 10_000,
    });
    expect(record.status).toBe("done");
    // sky is the first layer of the painting but the second of the reply.
    const errors = record.iterations[1]?.rejected[0] ?? [];
    expect(errors.some((e) => e.startsWith("/layers/1/ops/0"))).toBe(true);
    expect(errors.some((e) => e.startsWith("/layers/0/"))).toBe(false);
  });

  it("adds new regions, accepts an existing one repeated as it is, and drops those no longer used", async () => {
    const shore = {
      points: [
        { x: 0, y: 0.7 },
        { x: 0.4, y: 0.8 },
        { x: 0, y: 1 },
      ],
    };
    const water = {
      id: "water",
      ops: [{ op: "fill", region: "shore", color: "#3b4a60" }],
    };
    // Same region as in the painting, with its keys in another order.
    const lake = { h: 0.38, w: 1, y: 0.62, x: 0 };
    const record = await revise({ regions: { shore, lake }, layers: [water] });
    expect(record.status).toBe("done");
    const [before, after] = record.iterations.map((it) => it.painting);
    // Only the water layer painted in the lake, so it goes once the layer uses the shore instead.
    expect(before?.regions).toHaveProperty("lake");
    const { lake: _dropped, ...rest } = before?.regions ?? {};
    expect(after?.regions).toEqual({ ...rest, shore });
    expect(after?.layers[2]).toEqual(water);
    expect(after?.layers.slice(0, 2)).toEqual(before?.layers.slice(0, 2));
  });

  const mist = { id: "mist", ops: [{ op: "glaze", color: "#ffffff", opacity: 0.1 }] };
  const ids = (r: Awaited<ReturnType<typeof revise>>) => r.finalPainting?.layers.map((l) => l.id);

  it("adds a layer where the order puts it, or in front without one", async () => {
    const order = ["sky", "mist", "mountains", "water"];
    expect(ids(await revise({ order, layers: [mist] }))).toEqual(order);
    expect(ids(await revise({ layers: [mist] }))).toEqual(["sky", "mountains", "water", "mist"]);
  });

  it("removes and reorders layers without rewriting any", async () => {
    const record = await revise({ remove: ["mountains"], order: ["water", "sky"] });
    expect(ids(record)).toEqual(["water", "sky"]);
    expect(record.finalPainting?.regions).not.toHaveProperty("nearRidge");
  });

  it("has no size limit unless one is set", async () => {
    const layers = Array.from({ length: 40 }, (_, i) => ({ ...mist, id: `mist${i}` }));
    const big = { id: "sky", ops: Array.from({ length: 200 }, () => mist.ops[0]) };
    expect((await revise({ layers: [big, ...layers] })).finalPainting?.layers).toHaveLength(43);
    expect((await revise({ layers }, { maxLayers: 42 })).status).toBe("invalid_output");
    expect((await revise({ layers: [big] }, { maxOps: 100 })).status).toBe("invalid_output");
    expect((await revise({ layers: [mist] }, { maxLayers: 4, maxOps: 100 })).status).toBe("done");
  });

  it.each([
    ["an order that misses a layer", { order: ["sky", "water"], layers: [mist] }],
    ["an unknown layer to remove", { remove: ["fog"] }],
    ["a layer both removed and rewritten", { remove: ["water"], layers: [good.layers[1]] }],
    ["every layer removed", { remove: ["sky", "mountains", "water"] }],
    ["no layers", { layers: [] }],
    ["the same layer twice", { layers: [good.layers[0], good.layers[0]] }],
    ["an existing region changed", { ...good, regions: { lake: { x: 0, y: 0.5, w: 1, h: 0.5 } } }],
    ["regions that are not an object", { ...good, regions: [] }],
    ["an invalid new region", { ...good, regions: { shore: { x: 0, y: 2, w: 1, h: 0.5 } } }],
  ])("sends back a reply with %s", async (_name, reply) => {
    const record = await revise(reply);
    expect(record.status).toBe("invalid_output");
    expect(record.iterations).toHaveLength(1);
  });
});

describe("runSession stop reasons", () => {
  it("re-asks with a truncation hint when a reply hits the output limit", async () => {
    const c = cassette("landscape-retry");
    const painter = new ScriptedAdapter(profile("scripted"), c.painter.slice(1));
    const truncating = {
      profile: painter.profile,
      calls: 0,
      async complete(req: Parameters<ScriptedAdapter["complete"]>[0]) {
        this.calls++;
        if (this.calls === 1)
          return {
            text: "{",
            usage: { inputTokens: 1, outputTokens: 1, imageTokens: 0 },
            stopReason: "max_tokens" as const,
          };
        return painter.complete(req);
      },
    };
    const record = await runSession({
      brief: "x",
      canvas: CANVAS,
      painter: truncating,
      critic: new ScriptedAdapter(profile("scripted"), c.critic),
      maxIterations: 1,
      maxRetries: 1,
      observation: "B",
      imageTokenBudget: 0,
    });
    expect(record.iterations[0]?.rejected[0]?.[0]).toMatch(/cut off/);
    expect(painter.requests[0]?.prompt).toContain("cut off");
  });
});

describe("runSession failures keep the partial record", () => {
  const c = cassette("landscape-retry");
  const refusingCritic = {
    profile: profile("scripted"),
    async complete() {
      return {
        text: "",
        usage: { inputTokens: 5, outputTokens: 1, imageTokens: 0 },
        stopReason: "refusal" as const,
      };
    },
  };

  it("ends with status refused and still writes session.json", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "gaka-session-"));
    try {
      const record = await runSession({
        brief: "x",
        canvas: CANVAS,
        painter: new ScriptedAdapter(profile("scripted"), c.painter),
        critic: refusingCritic,
        maxIterations: 3,
        maxRetries: 2,
        observation: "B",
        imageTokenBudget: 0,
        outDir,
      });
      expect(record.status).toBe("refused");
      expect(record.usage.critic.inputTokens).toBe(5);
      expect(record.usage.painter.inputTokens).toBeGreaterThan(0);
      const saved = JSON.parse(readFileSync(join(outDir, "session.json"), "utf8"));
      expect(saved.status).toBe("refused");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("throws a SessionError carrying the usage spent before an unexpected error", async () => {
    const failingCritic = {
      profile: profile("scripted"),
      async complete(): Promise<never> {
        throw new Error("HTTP 529 overloaded");
      },
    };
    const err = await runSession({
      brief: "x",
      canvas: CANVAS,
      painter: new ScriptedAdapter(profile("scripted"), c.painter),
      critic: failingCritic,
      maxIterations: 3,
      maxRetries: 2,
      observation: "B",
      imageTokenBudget: 0,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionError);
    const { record, message } = err as SessionError;
    expect(message).toMatch(/529/);
    expect(record.status).toBe("error");
    expect(record.usage.painter.inputTokens).toBeGreaterThan(0);
  });
});
