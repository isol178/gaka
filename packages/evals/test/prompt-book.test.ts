import { beforeAll, describe, expect, it } from "vitest";
import * as prompts from "../../harness/src/prompts.ts";
import { collectPrompts, type PromptPage, renderPromptBook } from "../src/index.ts";

describe("the prompt book", () => {
  let pages: PromptPage[];
  beforeAll(async () => {
    pages = await collectPrompts();
  }, 60_000);

  it("has an entry for every prompt the harness exports", () => {
    const named = new Set(pages.flatMap((p) => p.source));
    expect(Object.keys(prompts).filter((name) => !named.has(name))).toEqual([]);
  });

  it("shows the system prompt each entry names", () => {
    const systems = Object.entries(prompts).filter(([name]) => name.endsWith("_SYSTEM"));
    for (const [name, text] of systems) {
      for (const p of pages.filter((x) => x.source.includes(name))) expect(p.system).toBe(text);
    }
  });

  it("escapes the text and marks only the lines that had something filled in", () => {
    const html = renderPromptBook(pages);
    expect(html).toContain('<div class="filled">Brief: A quiet mountain lake at dawn</div>');
    expect(html).toContain("<div>Return the plan JSON.</div>");
    expect(html).toContain("&lt;concrete change&gt;");
    expect(html).not.toContain("<concrete change>");
  });
});
