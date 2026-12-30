import { describe, expect, it } from "vitest";
import { galleryPage } from "../src/gallery.ts";
import { APP_STYLE, COLORS } from "../src/serve/style.ts";

/** The relative luminance of a color, and the contrast of two, as WCAG 2 defines them. */
function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

describe.each(["light", "dark"] as const)("the %s colors", (scheme) => {
  const c = COLORS[scheme];

  it("keep every kind of letter readable on the paper and on a card", () => {
    for (const name of ["ink", "muted", "accent", "danger"] as const)
      for (const ground of ["paper", "surface"] as const)
        expect(contrast(c[name], c[ground]), `${name} on ${ground}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keep the edges of buttons and fields, and the marks of the roles, visible", () => {
    for (const name of ["edge", "accent", "planner", "painter", "critic"] as const)
      for (const ground of ["paper", "surface"] as const)
        expect(contrast(c[name], c[ground]), `${name} on ${ground}`).toBeGreaterThanOrEqual(3);
  });
});

describe("the look of the pages", () => {
  it("names only colors, distances and sizes that exist", () => {
    for (const css of [APP_STYLE, galleryPage([])]) {
      const known = new Set([...css.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
      // Set on each figure of the gallery.
      known.add("--ratio");
      const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
      expect([...used].filter((v) => !known.has(v))).toEqual([]);
    }
  });

  it("has the same colors in gaka serve and in the public gallery", () => {
    const gallery = galleryPage([]);
    for (const scheme of ["light", "dark"] as const)
      for (const css of [APP_STYLE, gallery])
        expect(css).toContain(`--paper: ${COLORS[scheme].paper};`);
  });
});
