import { createHash } from "node:crypto";
import type { Painting } from "@gaka/dsl";
import { createCanvas, renderPainting } from "@gaka/renderer/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LatestRender } from "../src/index.ts";
import { compositionOf, noteLines, sinceText, strokeText } from "../src/serve/app/model.ts";
import { LivePainter, type OnCanvas } from "../src/serve/live-painter.ts";

const canvas = { width: 64, height: 48, seed: 7 };
const dab = (x: number, color: string) => ({
  op: "fill" as const,
  color,
  region: { x, y: 0.2, w: 0.2, h: 0.5 },
});
/** A sky that stays and a hill with as many strokes as given. */
function picture(strokes: number, color = "#335533"): Painting {
  return {
    version: "0.1",
    canvas,
    regions: Object.fromEntries(
      Array.from({ length: strokes }, (_, i) => [`r${i}`, dab(i * 0.15, color).region]),
    ),
    layers: [
      { id: "sky", ops: [{ op: "fill", color: "#88aacc" }] },
      {
        id: "hill",
        ops: Array.from({ length: strokes }, (_, i) => ({
          op: "fill" as const,
          color,
          region: `r${i}`,
        })) as Painting["layers"][number]["ops"],
      },
    ],
  };
}
const render = (painting: Painting, extra: Partial<LatestRender> = {}): LatestRender => ({
  iteration: 1,
  changed: ["hill"],
  painting,
  ...extra,
});

function live() {
  const sheet = createCanvas(10, 10);
  const seen: OnCanvas[] = [];
  const painter = new LivePainter(sheet as never, (now) => seen.push(now));
  const hash = () => {
    const { width, height } = sheet;
    const { data } = sheet.getContext("2d").getImageData(0, 0, width, height);
    return createHash("sha256").update(data).digest("hex");
  };
  return { painter, seen, hash };
}
const whole = (p: Painting) => renderPainting(p).pixelHash;

describe("a painting on the page while it is painted", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => void vi.useRealTimers());

  it("grows with a reply that is still arriving, and ends on the picture the harness drew", () => {
    const { painter, seen, hash } = live();
    painter.show(render(picture(2), { partial: true }));
    vi.runAllTimers();
    expect(seen.at(-1)).toMatchObject({ painted: 2, of: 2, moving: false });
    // More of it: only what is new is painted.
    const before = seen.length;
    painter.show(render(picture(4), { partial: true }));
    vi.runAllTimers();
    painter.show(render(picture(4)));
    vi.runAllTimers();
    const strokes = seen.slice(before).flatMap((n) => (n.stroke === undefined ? [] : [n.stroke]));
    expect(strokes).toEqual([
      { layer: "hill", op: 2 },
      { layer: "hill", op: 3 },
    ]);
    expect(hash()).toBe(whole(picture(4)));
  });

  it("shows what is there at once to someone who has just come, and once more when asked", () => {
    const { painter, seen, hash } = live();
    painter.show(render(picture(4)), true);
    expect(vi.getTimerCount()).toBe(0);
    expect(seen).toEqual([{ iteration: 1, painted: 4, of: 4, moving: false }]);
    expect(hash()).toBe(whole(picture(4)));
    painter.again();
    expect(hash()).not.toBe(whole(picture(4)));
    vi.runAllTimers();
    expect(hash()).toBe(whole(picture(4)));
  });

  it("goes over to the next version, and stops when the page is left", () => {
    const { painter, seen, hash } = live();
    painter.show(render(picture(3)));
    painter.show(render(picture(3, "#993322"), { iteration: 2 }));
    vi.runAllTimers();
    expect(seen.at(-1)).toMatchObject({ iteration: 2, painted: 3 });
    expect(hash()).toBe(whole(picture(3, "#993322")));
    painter.again();
    painter.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the words beside it", () => {
  it("say which stroke it is and how long it has been", () => {
    const now = { iteration: 2, painted: 3, of: 9, moving: true };
    expect(strokeText({ ...now, stroke: { layer: "hill", op: 1 } })).toBe(
      "反復 2・hill の 2 筆目（3/9 筆）",
    );
    expect(strokeText({ ...now, stroke: { layer: "sky" } })).toContain("sky（変更なし）");
    expect(strokeText({ ...now, moving: false })).toBe("反復 2・3/9 筆");
    expect([900, 61_000, 3_600_000].map(sinceText)).toEqual(["0秒", "1分1秒", "1時間0分0秒"]);
  });

  it("say which iteration used a note, and which are still to be used", () => {
    const [a, b] = [
      { text: "空を暗く", at: "1" },
      { base: 1, at: "2" },
    ];
    expect(noteLines([{ iteration: 2, ...a }], [a, b])).toEqual([
      "空を暗く（反復 2 で使いました）",
      expect.stringMatching(/反復 1 から描き直す（次の描き直しで使います）/),
    ]);
  });

  it("take the way the eye goes only for the picture it is about", () => {
    const composition = { iteration: 2, path: [{ what: "灯台", x: 0.5, y: 0.5 }] };
    const progress = { composition } as never;
    expect(compositionOf(2, [], progress)?.path).toHaveLength(1);
    expect(compositionOf(3, [], progress)).toBeUndefined();
    expect(compositionOf(undefined, [], progress)).toBeUndefined();
  });
});
