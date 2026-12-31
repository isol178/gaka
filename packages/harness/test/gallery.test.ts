import { describe, expect, it } from "vitest";
import { type Example, galleryOrder, galleryPage, loadExamples } from "../src/index.ts";

const [first] = loadExamples().examples;
if (first === undefined) throw new Error("expected an example in config/examples");
const example = (over: Partial<Example>): Example => ({ ...first, ...over });

describe("the gallery page", () => {
  it("puts the newest painting first, and those of a day in the order of their ids", () => {
    const ids = galleryOrder([
      example({ id: "b", paintedOn: "2026-12-29" }),
      example({ id: "c", paintedOn: "2027-01-03" }),
      example({ id: "a", paintedOn: "2026-12-29" }),
    ]).map((e) => e.id);
    expect(ids).toEqual(["c", "a", "b"]);
  });

  it("shows the image, the brief and the DSL of every example in config/examples", () => {
    const { examples } = loadExamples();
    const html = galleryPage(examples);
    for (const e of examples) {
      expect(html).toContain(`<a href="images/${e.id}.png"><img src="images/${e.id}.webp"`);
      expect(html).toContain(`<h2>${e.title}</h2>`);
      expect(html).toContain(`/blob/main/config/examples/${e.id}.json"`);
    }
    expect(html.match(/<figure /g)).toHaveLength(examples.length);
  });

  it("shows what a brief says as text, never as HTML", () => {
    const html = galleryPage([example({ title: "<b>", brief: '"><script>alert(1)</script>' })]);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>");
  });

  it("offers a video only where there is one, and loads nothing of it before it is played", () => {
    const [a, b] = [example({ id: "a", title: "霧" }), example({ id: "b" })];
    const html = galleryPage([a, b], new Map([["a", { seconds: 11.93, bytes: 143_200 }]]));
    expect(html.match(/<video /g)).toHaveLength(1);
    expect(html).toContain("描く過程を見る（12秒、144 KB）");
    const [tag = ""] = /<video [^>]*>/.exec(html) ?? [];
    expect(tag).toContain('preload="none"');
    expect(tag).toContain('src="videos/a.mp4"');
    expect(tag).toContain('poster="images/a.webp"');
    expect(tag).not.toContain("autoplay");
    expect(html).not.toContain("<script");
    expect(galleryPage([a])).not.toContain("描く過程を見る");
  });
});
