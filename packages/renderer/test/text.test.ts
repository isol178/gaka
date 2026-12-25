import { readFileSync } from "node:fs";
import { type Painting, parsePainting, type TextOp } from "@gaka/dsl";
import { describe, expect, it } from "vitest";
import { missingGlyphs } from "../src/fonts.ts";
import { renderPainting, textErrors, textReport } from "../src/node.ts";
import { breakLines, breakUnits } from "../src/text.ts";

function poster(): Painting {
  const r = parsePainting(
    readFileSync(
      new URL("../../dsl/test/fixtures/valid/book-fair-poster.json", import.meta.url),
      "utf8",
    ),
  );
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.painting;
}

/** The poster with its title op changed. */
function withTitle(change: Partial<TextOp>): Painting {
  const p = poster();
  const ops = p.layers[1]?.ops ?? [];
  ops[0] = { ...(ops[0] as TextOp), ...change };
  return p;
}

// One unit per character keeps the expected breaks easy to read.
const wrap = (text: string, max: number) => breakLines(text, max, (s) => [...s].length);

describe("breakLines", () => {
  it("breaks Japanese anywhere, but not before 。 or after 「", () => {
    expect(wrap("秋の古本市です", 4)).toEqual(["秋の古本", "市です"]);
    expect(wrap("秋の古本。市", 4)).toEqual(["秋の古", "本。市"]);
    expect(wrap("秋の古「本市", 4)).toEqual(["秋の古", "「本市"]);
  });

  it("keeps Latin words whole, drops spaces at a break and honours newlines", () => {
    expect(wrap("open every day", 10)).toEqual(["open every", "day"]);
    expect(wrap("a\nb", 10)).toEqual(["a", "b"]);
    expect(wrap("extraordinary", 5)).toEqual(["extraordinary"]);
  });
});

describe("the text op", () => {
  it("draws letters in its own fonts, and the two fonts differ", () => {
    const serif = renderPainting(poster()).pixelHash;
    expect(renderPainting(poster()).pixelHash).toBe(serif);
    expect(renderPainting(withTitle({ font: "sans" })).pixelHash).not.toBe(serif);
    expect(renderPainting(withTitle({ opacity: 0 })).pixelHash).not.toBe(serif);
  });

  it("accepts text that fits, and names a size that fits when it does not", () => {
    expect(textErrors(poster())).toEqual([]);
    const [error, ...rest] = textErrors(withTitle({ size: 0.6 }));
    expect(rest).toEqual([]);
    expect(error).toMatch(/^\/layers\/1\/ops\/0: "古本市" does not fit region 'titleBox'/);
    const size = Number(/use size ([\d.]+) or less/.exec(error ?? "")?.[1]);
    expect(size).toBeGreaterThan(0.2);
    expect(textErrors(withTitle({ size }))).toEqual([]);
  });

  it("rejects characters the font lacks instead of borrowing an installed font", () => {
    expect(missingGlyphs("sans", "古本市 Aé\n1")).toEqual([]);
    expect(textErrors(withTitle({ text: "古本市📚" }))[0]).toContain('no glyph for "📚"');
  });

  it("reports contrast, covered text and overlaps", () => {
    const [title, info] = textReport(poster());
    expect(title).toMatchObject({ layer: "text", text: "古本市", lines: 1, overlaps: [] });
    expect(title?.contrast).toBeGreaterThan(7);
    expect(info?.lines).toBe(2);
    expect(textReport(withTitle({ color: "#ecd5b0" }))[0]?.contrast).toBeLessThan(1.5);
    const covered = poster();
    covered.layers.push({ id: "cover", ops: [{ op: "fill", color: "#ffffff" }] });
    expect(textReport(covered)[0]?.contrast).toBe(1);
    const clash = textReport(withTitle({ region: "infoBox", size: 0.1 }));
    expect(clash[0]?.overlaps).toEqual(["11月3日 10時から\n中央公園"]);
  });
});

describe("letters that reach out of the em box", () => {
  /** Words alone on white, in a frame; black unless `op` says otherwise. */
  const alone = (
    op: Partial<TextOp>,
    canvas = { width: 400, height: 200, seed: 1 },
    frame = { x: 0.05, y: 0.05, w: 0.9, h: 0.9 },
  ): Painting => ({
    version: "0.1",
    canvas,
    regions: { frame },
    layers: [
      {
        id: "text",
        ops: [
          {
            op: "text",
            text: "",
            font: "serif",
            size: 0.3,
            color: "#000000",
            region: "frame",
            ...op,
          },
        ],
      },
    ],
  });
  /** Pixels for which `is` holds, as [x, y]. */
  const find = (p: Painting, is: (r: number, g: number, b: number) => boolean) => {
    const { rgba } = renderPainting(p);
    const out: [number, number][] = [];
    for (let i = 0; i < rgba.length; i += 4)
      if (is(rgba[i] ?? 0, rgba[i + 1] ?? 0, rgba[i + 2] ?? 0))
        out.push([(i / 4) % p.canvas.width, Math.floor(i / 4 / p.canvas.width)]);
    return out;
  };

  it.each(["sans", "serif", "heavy", "hand"] as const)("paints them whole in %s", (font) => {
    const paint: TextOp["paint"] = [{ op: "fill", color: "#0000ff" }];
    const varied: TextOp["letters"] = [{ rotate: -12, scale: 1.1 }, { shift: 0.1 }];
    for (const letters of [undefined, varied]) {
      const p = alone({
        text: "gypsy ÅQj",
        font,
        color: "#ff0000",
        paint,
        ...(letters ? { letters } : {}),
      });
      expect(textErrors(p)).toEqual([]);
      expect(find(p, (r, _g, b) => r > b + 8)).toEqual([]);
    }
  });

  it("keeps them inside the frame, and names a size that does", () => {
    const frame = { x: 0, y: 0.4, w: 1, h: 0.5 };
    const at = (size: number) =>
      alone({ text: "gypsy", valign: "bottom", size }, { width: 400, height: 200, seed: 1 }, frame);
    const error = textErrors(at(0.5))[0];
    const size = Number(/use size ([\d.]+) or less/.exec(error ?? "")?.[1]);
    expect(size).toBeGreaterThan(0.3);
    expect(textErrors(at(size))).toEqual([]);
    // The frame ends at row 180, and g, y and p stay above that.
    const ink = find(at(size), (r) => r < 128);
    expect(ink.length).toBeGreaterThan(100);
    expect(Math.max(...ink.map(([, y]) => y))).toBeLessThanOrEqual(180);
  });

  it("asks for a larger frame when no allowed size fits", () => {
    const frame = { x: 0, y: 0, w: 0.05, h: 0.05 };
    const p = alone({ text: "秋の古本市".repeat(30) }, { width: 400, height: 200, seed: 1 }, frame);
    expect(textErrors(p)[0]).toContain("use a larger region or fewer words");
  });

  it("measures small letters by their color, and says how small they are", () => {
    const canvas = { width: 512, height: 512, seed: 1 };
    for (const size of [0.012, 0.015, 0.03]) {
      const [report] = textReport(alone({ text: "11月3日 10時から", size }, canvas));
      expect(report?.contrast).toBeGreaterThan(12);
      expect(report?.px).toBe(Math.round(size * 512));
    }
    const pale = textReport(
      alone({ text: "11月3日 10時から", size: 0.015, color: "#dddddd" }, canvas),
    );
    expect(pale[0]?.contrast).toBeLessThan(2);
    const covered = alone({ text: "11月3日 10時から", size: 0.015 }, canvas);
    covered.layers.push({ id: "cover", ops: [{ op: "fill", color: "#ffffff" }] });
    expect(textReport(covered)[0]?.contrast).toBe(1);
  });

  it("does not report a shadow under the same words", () => {
    const p = alone({ text: "秋の市" });
    p.regions = {
      frame: { x: 0.05, y: 0.05, w: 0.9, h: 0.9 },
      below: { x: 0.06, y: 0.07, w: 0.9, h: 0.9 },
    };
    const top = p.layers[0]?.ops[0] as TextOp;
    p.layers[0]?.ops.unshift({ ...top, region: "below", color: "#999999" });
    const report = textReport(p);
    expect(report).toHaveLength(1);
    expect(report[0]).toMatchObject({ overlaps: [] });
    expect(report[0]?.contrast).toBeGreaterThan(3);
  });

  it("keeps combining marks with their letter", () => {
    const dakuten = "か\u3099";
    expect(breakUnits(`秋${dakuten}市`)).toEqual(["秋", dakuten, "市"]);
    const letters: TextOp["letters"] = [{ rotate: 0 }];
    const one = renderPainting(alone({ text: "e\u0301", letters })).pixelHash;
    expect(one).toBe(renderPainting(alone({ text: "e\u0301" })).pixelHash);
  });
});

describe("lettering", () => {
  const letters: TextOp["letters"] = [
    { scale: 1.2, rotate: -8 },
    { scale: 0.9, shift: 0.12 },
  ];
  const paint: TextOp["paint"] = [{ op: "fill", color: "#0000ff" }];
  const pixel = (p: Painting, x: number, y: number) => {
    const i = (y * p.canvas.width + x) * 4;
    return [...renderPainting(p).rgba.slice(i, i + 3)];
  };

  it("paints only inside the letters", () => {
    const plain = renderPainting(poster()).rgba;
    const painted = renderPainting(withTitle({ paint })).rgba;
    const changed: number[] = [];
    for (let i = 0; i < plain.length; i += 4) if (plain[i] !== painted[i]) changed.push(i);
    expect(changed.length).toBeGreaterThan(500);
    // A corner of the title's frame holds no letter, so the paint must not reach it.
    expect(pixel(withTitle({ paint }), 40, 52)).toEqual(pixel(poster(), 40, 52));
    // The letters are blue now, so they measure as the painted color, not the base color.
    const [report] = textReport(withTitle({ paint, color: "#ecd5b0" }));
    expect(report?.contrast).toBeGreaterThan(4);
  });

  it("varies characters and still keeps them in the frame", () => {
    const p = withTitle({ letters, size: 0.18 });
    expect(textErrors(p)).toEqual([]);
    expect(renderPainting(p).pixelHash).not.toBe(
      renderPainting(withTitle({ size: 0.18 })).pixelHash,
    );
    const size = Number(
      /use size ([\d.]+) or less/.exec(textErrors(withTitle({ letters, size: 0.6 }))[0] ?? "")?.[1],
    );
    expect(size).toBeGreaterThan(0.1);
    expect(textErrors(withTitle({ letters, size }))).toEqual([]);
  });

  it("counts letters across lines, without spaces", () => {
    const seen: [string, number][] = [];
    breakLines("ab cd ef", 2, (s, before) => {
      seen.push([s, before]);
      return s.length;
    });
    expect(seen).toContainEqual(["cd ef", 2]);
    expect(breakLines("ab cd\nef", 2, (s) => s.length)).toEqual(["ab", "cd", "ef"]);
  });

  it("rejects paint in an unknown region", () => {
    const p = withTitle({ paint: [{ op: "fill", color: "#0000ff", region: "nowhere" }] });
    const r = parsePainting(JSON.stringify(p));
    expect(r.ok ? [] : r.errors).toEqual([
      "/layers/1/ops/0/paint/0/region: unknown region 'nowhere'",
    ]);
  });
});
