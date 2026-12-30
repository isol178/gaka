import { describe, expect, it } from "vitest";
import { fitted, moved, WHOLE, zoomed } from "../src/serve/app/zoom.ts";

const picture = { width: 1000, height: 500 };
const box = { width: 400, height: 400 };

describe("an enlarged picture", () => {
  it("starts as large as it fits, whichever side is the tighter one", () => {
    expect(fitted(picture, box)).toEqual({ width: 400, height: 200 });
    expect(fitted({ width: 500, height: 1000 }, box)).toEqual({ width: 200, height: 400 });
  });

  it("keeps what is under the finger where it is", () => {
    const at = { x: 100, y: 20 };
    const v = zoomed(WHOLE, 4, at, picture, box);
    // The point of the picture that was there, in parts of its size, is there still.
    expect((at.x - v.x) / v.scale).toBeCloseTo(at.x);
    expect((at.y - v.y) / v.scale).toBeCloseTo(at.y);
  });

  it("stays between the whole picture and eight times as large", () => {
    expect(zoomed(WHOLE, 0.1, { x: 0, y: 0 }, picture, box)).toEqual(WHOLE);
    expect(zoomed(WHOLE, 100, { x: 0, y: 0 }, picture, box).scale).toBe(8);
  });

  it("cannot be pushed away from an edge, and stays in the middle where it is smaller", () => {
    const v = zoomed(WHOLE, 2, { x: 0, y: 0 }, picture, box);
    // 800 by 400 in 400 by 400: room to the sides, none up or down.
    expect(moved(v, { x: 9999, y: 9999 }, picture, box)).toEqual({ scale: 2, x: 200, y: 0 });
    expect(moved(WHOLE, { x: 50, y: 50 }, picture, box)).toEqual(WHOLE);
  });

  it("comes back to the middle when it is made small again", () => {
    const v = zoomed(WHOLE, 4, { x: 150, y: 0 }, picture, box);
    expect(zoomed(v, 1 / 4, { x: -150, y: 0 }, picture, box)).toEqual(WHOLE);
  });
});
