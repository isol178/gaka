import { describe, expect, it } from "vitest";
import {
  compareHref,
  type HistoryView,
  historyHref,
  routeOf,
  runHref,
} from "../src/serve/app/address.ts";

const all: HistoryView = { text: "", model: "", state: "", picked: [] };

describe("the addresses of the pages", () => {
  it("lead to the page they were made for, whatever is in a name", () => {
    const name = "2026 灯台/嵐?100%#1";
    expect(routeOf(runHref(name))).toEqual({ page: "atelier", run: name, exporting: false });
    expect(routeOf(`${runHref(name)}/export`)).toMatchObject({ run: name, exporting: true });
    expect(routeOf(compareHref([name, "b"]))).toEqual({ page: "compare", runs: [name, "b"] });
    expect(routeOf("#/latest")).toEqual({ page: "latest" });
    expect(routeOf("#/examples/lake")).toEqual({ page: "example", id: "lake" });
    expect(routeOf("#/start/from/a/2")).toEqual({
      page: "start",
      from: { run: "a", iteration: 2 },
    });
  });

  it("keep what the history shows", () => {
    const view = { text: "赤い きつね & 雪", model: "a/b", state: "done", picked: ["x y", "z"] };
    expect(routeOf(historyHref(view))).toEqual({ page: "history", view });
    expect(historyHref(all)).toBe("#/");
    for (const empty of ["", "#", "#/"])
      expect(routeOf(empty)).toEqual({ page: "history", view: all });
  });

  it("do not break the page when someone changed them", () => {
    expect(routeOf("#/runs/100%")).toMatchObject({ page: "atelier", run: "100%" });
    expect(routeOf("#/?pick=a&pick=a&pick=b&pick=c")).toMatchObject({
      view: { picked: ["a", "b"] },
    });
    expect(routeOf("#/nowhere")).toEqual({ page: "history", view: all });
  });
});
