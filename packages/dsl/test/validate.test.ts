import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { filledArea, parsePainting, schemaForModel, validatePainting } from "../src/index.ts";

const fixtures = (kind: "valid" | "invalid") => {
  const dir = new URL(`./fixtures/${kind}/`, import.meta.url);
  return readdirSync(dir).map((f) => [f, readFileSync(new URL(f, dir), "utf8")] as const);
};

describe("validatePainting", () => {
  it.each(fixtures("valid"))("accepts %s", (_name, text) => {
    const r = parsePainting(text);
    expect(r.ok ? [] : r.errors).toEqual([]);
  });

  it.each(fixtures("invalid"))("rejects %s with a located error", (_name, text) => {
    const r = parsePainting(text);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.errors.every((e) => e.startsWith("/") || e.startsWith("(root)"))).toBe(true);
  });

  it("rejects duplicate layer ids", () => {
    const r = validatePainting({
      version: "0.1",
      canvas: { width: 64, height: 64, seed: 0 },
      layers: [
        { id: "a", ops: [] },
        { id: "a", ops: [] },
      ],
    });
    expect(r).toMatchObject({ ok: false, errors: [expect.stringContaining("duplicate layer id")] });
  });
});

describe("polygon regions", () => {
  const withRegion = (region: unknown) => ({
    version: "0.1",
    canvas: { width: 64, height: 64, seed: 0 },
    regions: { ridge: region },
    layers: [{ id: "a", ops: [{ op: "fill", region: "ridge", color: "#000000" }] }],
  });

  it("accepts a triangle", () => {
    const tri = {
      points: [
        { x: 0, y: 1 },
        { x: 0.5, y: 0 },
        { x: 1, y: 1 },
      ],
    };
    expect(validatePainting(withRegion(tri)).ok).toBe(true);
  });

  it("names the region when the polygon has no area", () => {
    const flat = {
      points: [
        { x: 0, y: 0.5 },
        { x: 0.5, y: 0.5 },
        { x: 1, y: 0.5 },
      ],
    };
    expect(validatePainting(withRegion(flat))).toMatchObject({
      ok: false,
      errors: [
        expect.stringMatching(/^\/regions\/ridge\/points: polygon encloses no visible area/),
      ],
    });
  });

  it("accepts a region whose outline crosses itself", () => {
    const bow = {
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
      ],
    };
    expect(filledArea(bow.points, "evenodd")).toBeCloseTo(0.5);
    expect(validatePainting(withRegion(bow)).ok).toBe(true);
  });

  it("rejects an outline drawn twice, which the even-odd rule leaves empty", () => {
    const once = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
    ];
    expect(validatePainting(withRegion({ points: [...once, ...once] })).ok).toBe(false);
  });

  it.each([
    // 8 x 8 pixels on a common canvas: an eye or a nose, far less than a ten-thousandth of it.
    [8, true],
    [0.5, false],
  ])("measures a polygon in pixels: %s px wide is valid: %s", (px, ok) => {
    const canvas = { width: 1024, height: 768, seed: 1 };
    const [w, h] = [px / canvas.width, px / canvas.height];
    const eye = {
      points: [
        { x: 0.5, y: 0.5 },
        { x: 0.5 + w, y: 0.5 },
        { x: 0.5 + w, y: 0.5 + h },
        { x: 0.5, y: 0.5 + h },
      ],
    };
    const r = validatePainting({
      version: "0.1",
      canvas,
      regions: { eye },
      layers: [{ id: "fox", ops: [{ op: "fill", region: "eye", color: "#000000" }] }],
    });
    expect(r.ok).toBe(ok);
    if (!r.ok) expect(r.errors[0]).toContain("0.25 square pixels, needs at least 1");
  });

  it("rejects a region that mixes rectangle and polygon fields", () => {
    const mixed = {
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
      ],
    };
    expect(validatePainting(withRegion(mixed)).ok).toBe(false);
  });

  it("computes area as a share of the canvas", () => {
    const square = [
      { x: 0, y: 0 },
      { x: 0.5, y: 0 },
      { x: 0.5, y: 0.5 },
      { x: 0, y: 0.5 },
    ];
    expect(filledArea(square, "evenodd")).toBeCloseTo(0.25);
    expect(filledArea([...square].reverse(), "evenodd")).toBeCloseTo(0.25);
  });
});

describe("parsePainting", () => {
  const minimal =
    '{"version":"0.1","canvas":{"width":64,"height":64,"seed":0},"layers":[{"id":"a","ops":[]}]}';

  it("accepts JSON wrapped in a fenced block", () => {
    expect(parsePainting(`Here you go:\n\`\`\`json\n${minimal}\n\`\`\``).ok).toBe(true);
  });

  it("accepts a bare fence without a language tag", () => {
    expect(parsePainting(`\`\`\`\n${minimal}\n\`\`\``).ok).toBe(true);
  });

  it("stays linear on adversarial fenced input (CodeQL js/polynomial-redos)", () => {
    const evil = `\`\`\`\n${"\n ".repeat(200_000)}`;
    const started = performance.now();
    expect(parsePainting(evil).ok).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("reports malformed JSON instead of throwing", () => {
    const r = parsePainting("{ not json");
    expect(r).toMatchObject({ ok: false, errors: [expect.stringMatching(/^invalid JSON/)] });
  });
});

describe("errors about ops", () => {
  const errorsOf = (...ops: unknown[]) => {
    const r = validatePainting({
      version: "0.1",
      canvas: { width: 64, height: 64, seed: 0 },
      layers: [{ id: "a", ops }],
    });
    return r.ok ? [] : r.errors;
  };

  it("checks an op only against the kind it names", () => {
    expect(errorsOf({ op: "scatter", size: 0.1, count: 3, palette: ["#000000"] })).toEqual([
      "/layers/0/ops/0: must have required property 'shape'",
    ]);
  });

  it("lists the ops there are when the name is unknown or missing", () => {
    const message = expect.stringMatching(/^\/layers\/0\/ops\/0\/op: must be one of .*"scatter"/);
    expect(errorsOf({ op: "spray" })).toEqual([message]);
    expect(errorsOf({ color: "#000000" })).toEqual([message]);
  });

  it("does not offer text inside letters", () => {
    const text = { op: "text", region: "r", text: "a", font: "sans", size: 0.1, color: "#000000" };
    const [error] = errorsOf({ ...text, paint: [{ op: "text" }] });
    expect(error).toContain("/paint/0/op: must be one of");
    expect(error).not.toContain('"text"');
  });

  it("reports one broken op among many without filling the list", () => {
    const broken = Array.from({ length: 15 }, () => ({ op: "fill" }));
    expect(errorsOf(...broken, { op: "glaze", color: "#000000" })).toHaveLength(16);
  });
});

describe("scatter shapes", () => {
  const points = (...xy: [number, number][]) => xy.map(([x, y]) => ({ x, y }));
  const bow = points([0, 0], [1, 1], [1, 0], [0, 1]);
  const square = points([0, 0], [1, 0], [1, 1], [0, 1]);

  it("measures what the nonzero rule paints", () => {
    expect(filledArea(square, "nonzero")).toBeCloseTo(1);
    expect(filledArea([...square].reverse(), "nonzero")).toBeCloseTo(1);
    expect(filledArea(bow, "nonzero")).toBeCloseTo(0.5);
    expect(filledArea([...square, ...square], "nonzero")).toBeCloseTo(1); // twice around paints it once
    expect(filledArea(points([0, 0], [0.5, 0.5], [1, 1]), "nonzero")).toBeCloseTo(0);
  });

  it.each([
    ["accepts an outline that crosses itself", bow, true],
    ["rejects points on one line", points([0, 0], [0.5, 0.5], [1, 1]), false],
  ])("%s", (_name, shape, ok) => {
    const op = { op: "scatter", shape, size: 0.1, count: 3, palette: ["#000000"] };
    const painting = {
      version: "0.1",
      canvas: { width: 64, height: 64, seed: 0 },
      layers: [{ id: "a", ops: [op] }],
    };
    expect(validatePainting(painting).ok).toBe(ok);
  });
});

describe("smooth", () => {
  const points = [
    { x: 0.1, y: 0.9 },
    { x: 0.5, y: 0.1 },
    { x: 0.9, y: 0.9 },
  ];
  it.each([
    ["a polygon", { points, smooth: 1 }, true],
    ["a value above 1", { points, smooth: 1.5 }, false],
    ["a rectangle", { x: 0, y: 0, w: 1, h: 1, smooth: 1 }, false],
  ])("%s", (_, region, ok) => {
    const painting = {
      version: "0.1",
      canvas: { width: 64, height: 64, seed: 1 },
      regions: { r: region },
      layers: [{ id: "a", ops: [{ op: "fill", region: "r", color: "#000000" }] }],
    };
    expect(validatePainting(painting).ok).toBe(ok);
  });
});

describe("ellipse regions", () => {
  const errorsOf = (region: unknown) => {
    const r = validatePainting({
      version: "0.1",
      canvas: { width: 100, height: 200, seed: 1 },
      regions: { r: region },
      layers: [{ id: "a", ops: [{ op: "fill", region: "r", color: "#000000" }] }],
    });
    return r.ok ? [] : r.errors;
  };

  it("accepts an ellipse, turned or not", () => {
    expect(errorsOf({ cx: 0.5, cy: 0.5, rx: 0.1, ry: 0.2 })).toEqual([]);
    expect(errorsOf({ cx: 0, cy: 1, rx: 1, ry: 0.2, angle: -30 })).toEqual([]);
  });

  it("rejects one too small to see", () => {
    expect(errorsOf({ cx: 0.5, cy: 0.5, rx: 0.004, ry: 0.004 })).toEqual([
      expect.stringMatching(/^\/regions\/r: ellipse encloses no visible area: 0\.50/),
    ]);
  });

  it("reports only what is wrong with the kind of region that was meant", () => {
    expect(errorsOf({ cx: 0.5, cy: 0.5, rx: 0.1 })).toEqual([
      "/regions/r: must have required property 'ry'",
    ]);
    expect(errorsOf({ cx: 0.5, cy: 0.5, rx: 0.1, ry: 2 })).toEqual(["/regions/r/ry: must be <= 1"]);
    expect(errorsOf({ x: 0, y: 0, w: 1 })).toEqual(["/regions/r: must have required property 'h'"]);
    const points = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1 }];
    expect(errorsOf({ points, closed: true })).toEqual([
      "/regions/r: must NOT have additional properties 'closed'",
      "/regions/r/points/2: must have required property 'y'",
    ]);
    expect(errorsOf("sky").length).toBeGreaterThan(0);
  });
});

describe("gradients", () => {
  const stops = [
    { at: 0, color: "#000000" },
    { at: 1, color: "#ffffff", opacity: 0.5 },
  ];
  const errorsOf = (op: object) => {
    const r = validatePainting({
      version: "0.1",
      canvas: { width: 64, height: 64, seed: 1 },
      layers: [{ id: "a", ops: [op] }],
    });
    return r.ok ? [] : r.errors;
  };

  it.each([
    [{ op: "fill", gradient: { type: "linear", angle: 30, stops } }],
    [{ op: "glaze", opacity: 0.5, gradient: { type: "radial", cx: 0.2, rx: 1.5, stops } }],
  ])("accepts %j", (op) => {
    expect(errorsOf(op)).toEqual([]);
  });

  it("needs a color or a gradient, and not both", () => {
    const at = "/layers/0/ops/0";
    const gradient = { type: "linear", stops };
    expect(errorsOf({ op: "fill" })).toEqual([`${at}: must have required property 'color'`]);
    expect(errorsOf({ op: "glaze", opacity: 1 })).toHaveLength(1);
    expect(errorsOf({ op: "fill", color: "#000000", gradient })).toHaveLength(1);
    expect(errorsOf({ op: "fill", colorTo: "#000000" })).toHaveLength(1);
  });

  it("rejects settings of the other type and a single stop", () => {
    expect(errorsOf({ op: "fill", gradient: { type: "linear", cx: 0.5, stops } })).toEqual([
      "/layers/0/ops/0/gradient/cx: does not apply to a linear gradient",
    ]);
    expect(errorsOf({ op: "fill", gradient: { type: "radial", angle: 0, stops } })).toHaveLength(1);
    const one = { type: "radial", stops: stops.slice(1) };
    expect(errorsOf({ op: "fill", gradient: one })[0]).toMatch(/gradient\/stops/);
  });

  it("checks the paint inside letters too", () => {
    const r = validatePainting({
      version: "0.1",
      canvas: { width: 64, height: 64, seed: 1 },
      regions: { t: { x: 0, y: 0, w: 1, h: 1 } },
      layers: [
        {
          id: "a",
          ops: [
            {
              op: "text",
              region: "t",
              text: "a",
              font: "sans",
              size: 0.2,
              color: "#000000",
              paint: [{ op: "fill" }],
            },
          ],
        },
      ],
    });
    expect(r).toMatchObject({
      ok: false,
      errors: [expect.stringContaining("/paint/0: must have required property 'color'")],
    });
  });
});

describe("blend", () => {
  const errorsOf = (op: object) => {
    const r = validatePainting({
      version: "0.1",
      canvas: { width: 64, height: 64, seed: 1 },
      layers: [{ id: "a", ops: [op] }],
    });
    return r.ok ? [] : r.errors;
  };

  it("is taken by the ops that lay down color, and names the modes there are", () => {
    expect(errorsOf({ op: "fill", color: "#000000", blend: "multiply" })).toEqual([]);
    expect(errorsOf({ op: "stroke", palette: ["#000000"], blend: "normal" })).toEqual([]);
    expect(errorsOf({ op: "noise", strength: 0.1, blend: "screen" })).toHaveLength(1);
    expect(errorsOf({ op: "fill", color: "#000000", blend: "burn" })[0]).toContain("soft-light");
  });
});

describe("script op", () => {
  const withOp = (op: object) => ({
    version: "0.1",
    canvas: { width: 64, height: 64, seed: 0 },
    layers: [
      { id: "a", ops: [{ op: "script", code: ["return x;"], palette: ["#000000"], ...op }] },
    ],
  });

  it("is accepted once the harness has run it", () => {
    expect(validatePainting(withOp({ drawn: [[0, 0, 0, 0.1, 1, 1, 0]] })).ok).toBe(true);
  });

  it.each([
    ["not run yet", {}, /drawn: missing/],
    ["a color the palette lacks", { drawn: [[1, 0, 0, 0.1, 1, 1, 0]] }, /drawn\/0\/0: must be/],
    ["half a point", { drawn: [[0, 0, 0, 0.1, 1, 1, 0, 1]] }, /drawn\/0: needs x, y and width/],
    ["a negative width", { drawn: [[0, 0, 0, -0.1, 1, 1, 0]] }, /widths must not be negative/],
  ])("is rejected with %s", (_what, op, error) => {
    expect(validatePainting(withOp(op))).toMatchObject({
      ok: false,
      errors: [expect.stringMatching(error)],
    });
  });

  it("may lack its lines in a reply the harness has yet to run", () => {
    expect(validatePainting(withOp({}), { scripts: "undrawn" }).ok).toBe(true);
    const r = validatePainting(withOp({ op: "splash" }), { scripts: "undrawn" });
    expect(r.ok ? [] : r.errors.join()).toContain('"script"');
  });

  it.each([
    ["well written", {}],
    ["badly written", { code: "return x;", palette: undefined }],
  ])("is an unknown op, however %s, when scripts are off", (_what, op) => {
    const r = validatePainting(withOp(op), { scripts: "none" });
    const made = validatePainting(withOp({ op: "splash" }), { scripts: "none" });
    expect(r.ok).toBe(false);
    expect(r).toEqual(made);
  });

  it("is not in the schema a model sees unless scripts are on", () => {
    const off = JSON.stringify(schemaForModel({ scripts: false }));
    expect(off).not.toMatch(/ScriptOp|"script"|"drawn"/);
    const on = JSON.stringify(schemaForModel({ scripts: true }));
    expect(on).toContain('"const":"script"');
    expect(on).not.toContain('"drawn"');
  });

  it("is not suggested to a model that made up an op", () => {
    const r = validatePainting(withOp({ op: "splash" }));
    expect(r.ok ? [] : r.errors.join()).not.toContain('"script"');
  });
});
