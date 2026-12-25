import { describe, expect, it } from "vitest";
import {
  RecordingAdapter,
  runSession,
  ScriptedAdapter,
  type SessionConfig,
  toCassette,
} from "../src/index.ts";
import { CANVAS, cassette, profile } from "./helpers.ts";

const BASE: Omit<SessionConfig, "painter" | "critic" | "planner"> = {
  brief: "A quiet mountain lake at dawn",
  canvas: CANVAS,
  maxIterations: 4,
  maxRetries: 2,
  observation: "C",
  imageTokenBudget: 10_000,
};

describe("RecordingAdapter", () => {
  it("records a run that replays to the same paintings, tokens and status", async () => {
    const c = cassette("landscape-planned");
    // Stand-ins for real models: replies come from a cassette, token counts are estimated.
    const planner = new RecordingAdapter(new ScriptedAdapter(profile("scripted"), c.planner ?? []));
    const painter = new RecordingAdapter(new ScriptedAdapter(profile("scripted"), c.painter));
    const critic = new RecordingAdapter(new ScriptedAdapter(profile("scripted"), c.critic));
    const original = await runSession({ ...BASE, planner, painter, critic });

    const recorded = JSON.parse(
      JSON.stringify(toCassette("round trip", { planner, painter, critic })),
    ) as ReturnType<typeof toCassette>;
    expect(recorded.painter).toHaveLength(c.painter.length);
    expect(recorded.painter[0]?.usage?.inputTokens).toBeGreaterThan(0);

    const replayed = await runSession({
      ...BASE,
      planner: new ScriptedAdapter(profile("scripted"), recorded.planner ?? []),
      painter: new ScriptedAdapter(profile("scripted"), recorded.painter),
      critic: new ScriptedAdapter(profile("scripted"), recorded.critic),
    });
    expect(replayed.status).toBe(original.status);
    expect(replayed.iterations.map((it) => it.pixelHash)).toEqual(
      original.iterations.map((it) => it.pixelHash),
    );
    expect(replayed.usage).toEqual(original.usage);
  });

  it("keeps a refusal so the replay refuses at the same point", async () => {
    const refusing = {
      profile: profile("scripted"),
      async complete() {
        return {
          text: "",
          usage: { inputTokens: 3, outputTokens: 0, imageTokens: 0 },
          stopReason: "refusal" as const,
        };
      },
    };
    const painter = new RecordingAdapter(refusing);
    const critic = new RecordingAdapter(new ScriptedAdapter(profile("scripted"), []));
    const original = await runSession({ ...BASE, painter, critic });
    expect(original.status).toBe("refused");

    const recorded = toCassette("refusal", { painter, critic });
    expect(recorded.painter[0]?.stopReason).toBe("refusal");
    expect(recorded.planner).toBeUndefined();
    const replayed = await runSession({
      ...BASE,
      painter: new ScriptedAdapter(profile("scripted"), recorded.painter),
      critic: new ScriptedAdapter(profile("scripted"), recorded.critic),
    });
    expect(replayed.status).toBe("refused");
  });

  it("replays comparisons in the order they were asked, however slow each reply was", async () => {
    const c = cassette("landscape-compared");
    const inner = new ScriptedAdapter(profile("scripted"), c.critic);
    let calls = 0;
    const slowThird = {
      profile: inner.profile,
      async complete(req: Parameters<typeof inner.complete>[0]) {
        const call = ++calls;
        const res = await inner.complete(req);
        // The first comparison call is the third one the Critic gets.
        if (call === 3) await new Promise((done) => setTimeout(done, 50));
        return res;
      },
    };
    const painter = new RecordingAdapter(new ScriptedAdapter(profile("scripted"), c.painter));
    const critic = new RecordingAdapter(slowThird);
    const original = await runSession({ ...BASE, painter, critic, compare: true });
    const recorded = toCassette("slow", { painter, critic });
    const replayed = await runSession({
      ...BASE,
      compare: true,
      painter: new ScriptedAdapter(profile("scripted"), recorded.painter),
      critic: new ScriptedAdapter(profile("scripted"), recorded.critic),
    });
    expect(original.iterations.at(-1)?.comparison?.verdict).toBe("better");
    expect(replayed.iterations.at(-1)?.comparison).toEqual(original.iterations.at(-1)?.comparison);
  });

  it("records a failed call, so the replies after it stay in place", async () => {
    const failing = {
      profile: profile("scripted"),
      complete: () => Promise.reject(new Error("overloaded")),
    };
    const critic = new RecordingAdapter(failing);
    await expect(critic.complete({ system: "", prompt: "" })).rejects.toThrow("overloaded");
    expect(critic.turns).toEqual([{ text: "", error: "overloaded" }]);
    const replay = new ScriptedAdapter(profile("scripted"), critic.turns);
    await expect(replay.complete({ system: "", prompt: "" })).rejects.toThrow("overloaded");
  });

  it("exposes the wrapped adapter's profile", () => {
    const inner = new ScriptedAdapter(profile("scripted-blind"), []);
    expect(new RecordingAdapter(inner).profile.id).toBe("scripted-blind");
  });
});
