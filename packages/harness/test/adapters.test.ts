import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AnthropicAdapter,
  createAdapter,
  estimateImageTokens,
  GoogleAdapter,
  OpenAIAdapter,
  OpenAICompatibleAdapter,
  parseProfile,
  requiredEnv,
  type SdkOptions,
} from "../src/index.ts";
import { profile, profiles } from "./helpers.ts";

// IHDR width/height live at bytes 16..24; that is all the token estimate reads.
const png = Buffer.alloc(33);
png.writeUInt32BE(1000, 16);
png.writeUInt32BE(1000, 20);

function fetchReturning(body: unknown) {
  return vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }),
  );
}

function sentBody(fetch: ReturnType<typeof fetchReturning | typeof anthropicFetch>) {
  const [url, init] = fetch.mock.calls[0] ?? [];
  return {
    url: String(url),
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)),
  };
}

const anthropicMessage = (over: Record<string, unknown> = {}) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-5",
  content: [{ type: "text", text: "{}" }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 2 },
  ...over,
});

/** Answers like the Messages API: server-sent events when the request asks to stream. */
function anthropicFetch(message: ReturnType<typeof anthropicMessage>) {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (JSON.parse(String(init?.body)).stream !== true) {
      return new Response(JSON.stringify(message), {
        headers: { "content-type": "application/json" },
      });
    }
    const { content, stop_reason, stop_sequence, usage } = message;
    const events = [
      { type: "message_start", message: { ...message, content: [], stop_reason: null } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: content[0]?.text },
      },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason, stop_sequence }, usage },
      { type: "message_stop" },
    ];
    const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });
}

const openaiCompletion = (finish: string) => ({
  id: "c1",
  object: "chat.completion",
  created: 0,
  model: "gpt",
  choices: [{ index: 0, message: { role: "assistant", content: "{}" }, finish_reason: finish }],
  usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
});

const { maxOutputTokens: _claudeCap, ...claudeProfile } = profile("claude-opus-5-5");
const openaiProfile = parseProfile({
  ...claudeProfile,
  id: "openai-test",
  adapter: "openai",
  model: "gpt-test",
  apiKeyEnv: "OPENAI_API_KEY",
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Stands in for Application Default Credentials so tests never look for real ones. */
const googleAuthClient = {
  getRequestHeaders: async () => new Headers({ authorization: "Bearer adc" }),
} as unknown as NonNullable<SdkOptions["googleAuthClient"]>;

describe("capability profiles", () => {
  it("every config/models/*.json is valid and named after its id", () => {
    expect(profiles.size).toBeGreaterThan(0);
  });

  it("rejects unknown fields", () => {
    expect(() => parseProfile({ ...profile("scripted"), extra: 1 })).toThrow(
      /invalid capability profile/,
    );
  });

  it("requires a cassette for scripted profiles", () => {
    expect(() => createAdapter(profile("scripted"))).toThrow(/cassette/);
  });

  it("builds SDK adapters for providers that have one", () => {
    expect(createAdapter(profile("claude-opus-5-5"), { ANTHROPIC_API_KEY: "k" })).toBeInstanceOf(
      AnthropicAdapter,
    );
    expect(createAdapter(openaiProfile, { OPENAI_API_KEY: "k" })).toBeInstanceOf(OpenAIAdapter);
    expect(createAdapter(profile("gemini-4-carbon"), { GEMINI_API_KEY: "k" })).toBeInstanceOf(
      GoogleAdapter,
    );
    expect(createAdapter(profile("local-ollama"), {})).toBeInstanceOf(OpenAICompatibleAdapter);
  });
});

describe("AnthropicAdapter (SDK)", () => {
  it("sends images before text through the Messages API and maps usage", async () => {
    const fetch = anthropicFetch(anthropicMessage());
    const a = new AnthropicAdapter(profile("claude-opus-5-5"), {
      env: { ANTHROPIC_API_KEY: "k" },
      fetch,
    });
    const res = await a.complete({ system: "s", prompt: "p", images: [{ label: "full", png }] });
    const sent = sentBody(fetch);
    expect(sent.url).toBe("https://api.anthropic.com/v1/messages");
    expect(sent.headers.get("authorization")).toBe("Bearer k");
    expect(sent.body.model).toBe("claude-opus-5-5");
    expect(sent.body.system).toBe("s");
    expect(sent.body.messages[0].content.map((c: { type: string }) => c.type)).toEqual([
      "image",
      "text",
    ]);
    expect(sent.body).not.toHaveProperty("temperature");
    expect(res).toEqual({
      text: "{}",
      stopReason: "end",
      usage: { inputTokens: 10, outputTokens: 2, imageTokens: 1334 },
    });
  });

  it.each([
    ["max_tokens", "max_tokens"],
    ["model_context_window_exceeded", "max_tokens"],
    ["refusal", "refusal"],
  ])("maps stop_reason %s to %s", async (stop, expected) => {
    const fetch = anthropicFetch(anthropicMessage({ stop_reason: stop }));
    const a = new AnthropicAdapter(profile("claude-opus-5-5"), {
      env: { ANTHROPIC_API_KEY: "k" },
      fetch,
    });
    expect((await a.complete({ system: "", prompt: "" })).stopReason).toBe(expected);
  });

  it("streams only when the output cap is high, and defaults to 16,000 tokens", async () => {
    const { maxOutputTokens, ...uncapped } = profile("claude-opus-5-5");
    expect(maxOutputTokens).toBe(128_000);
    for (const [p, max, stream] of [
      [profile("claude-opus-5-5"), 128_000, true],
      [uncapped, 16_000, undefined],
    ] as const) {
      const fetch = anthropicFetch(anthropicMessage());
      const a = new AnthropicAdapter(p, { env: { ANTHROPIC_API_KEY: "k" }, fetch });
      expect((await a.complete({ system: "", prompt: "p" })).text).toBe("{}");
      expect(sentBody(fetch).body.max_tokens).toBe(max);
      expect(sentBody(fetch).body.stream).toBe(stream);
    }
  });

  it("fails fast when the API key env var is missing", () => {
    expect(() => new AnthropicAdapter(profile("claude-opus-5-5"), { env: {} })).toThrow(
      /ANTHROPIC_API_KEY/,
    );
  });
});

describe("OpenAIAdapter (SDK)", () => {
  it("sends text then images through chat completions and maps usage", async () => {
    const fetch = fetchReturning(openaiCompletion("stop"));
    const a = new OpenAIAdapter(openaiProfile, { env: { OPENAI_API_KEY: "k" }, fetch });
    const res = await a.complete({ system: "s", prompt: "p", images: [{ label: "full", png }] });
    const sent = sentBody(fetch);
    expect(sent.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(sent.headers.get("authorization")).toBe("Bearer k");
    expect(sent.body.messages[0]).toEqual({ role: "system", content: "s" });
    expect(sent.body.messages[1].content.map((c: { type: string }) => c.type)).toEqual([
      "text",
      "image_url",
    ]);
    expect(res).toEqual({
      text: "{}",
      stopReason: "end",
      usage: { inputTokens: 5, outputTokens: 1, imageTokens: 1334 },
    });
  });

  it.each([
    ["length", "max_tokens"],
    ["content_filter", "refusal"],
  ])("maps finish_reason %s to %s", async (finish, expected) => {
    const fetch = fetchReturning(openaiCompletion(finish));
    const a = new OpenAIAdapter(openaiProfile, { env: { OPENAI_API_KEY: "k" }, fetch });
    expect((await a.complete({ system: "", prompt: "" })).stopReason).toBe(expected);
  });
});

describe("OpenAICompatibleAdapter (HTTP, servers without an SDK)", () => {
  it("talks to the configured base URL without auth for local servers", async () => {
    const fetch = fetchReturning(openaiCompletion("stop"));
    vi.stubGlobal("fetch", fetch);
    const res = await new OpenAICompatibleAdapter(profile("local-ollama"), {}).complete({
      system: "s",
      prompt: "p",
    });
    const sent = sentBody(fetch);
    expect(sent.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(sent.headers.has("authorization")).toBe(false);
    expect(res).toEqual({
      text: "{}",
      stopReason: "end",
      usage: { inputTokens: 5, outputTokens: 1, imageTokens: 0 },
    });
  });

  it("maps finish_reason length to max_tokens", async () => {
    vi.stubGlobal("fetch", fetchReturning(openaiCompletion("length")));
    const res = await new OpenAICompatibleAdapter(profile("local-ollama"), {}).complete({
      system: "",
      prompt: "",
    });
    expect(res.stopReason).toBe("max_tokens");
  });

  it("refuses to fall back to api.openai.com when baseUrl is missing", async () => {
    const { baseUrl: _omit, ...noBase } = profile("local-ollama");
    expect(() => parseProfile(noBase)).toThrow(/invalid capability profile/);
    expect(() => new OpenAICompatibleAdapter(noBase, {})).toThrow(/needs baseUrl/);
  });

  it("fails at construction, not mid-session, when its API key env var is missing", () => {
    const keyed = { ...profile("local-ollama"), apiKeyEnv: "LOCAL_LLM_KEY" };
    expect(() => new OpenAICompatibleAdapter(keyed, {})).toThrow(/LOCAL_LLM_KEY/);
  });
});

const geminiResponse = (finish: string, extra: Record<string, unknown> = {}) => ({
  candidates: [{ content: { role: "model", parts: [{ text: "{}" }] }, finishReason: finish }],
  usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2, thoughtsTokenCount: 5 },
  ...extra,
});

describe("GoogleAdapter (SDK)", () => {
  it("sends inline images before text with a system instruction and counts thinking as output", async () => {
    const fetch = fetchReturning(geminiResponse("STOP"));
    const g = new GoogleAdapter(profile("gemini-4-carbon"), {
      env: { GEMINI_API_KEY: "k" },
      fetch,
    });
    const res = await g.complete({ system: "s", prompt: "p", images: [{ label: "full", png }] });
    const sent = sentBody(fetch);
    expect(sent.url).toMatch(
      /generativelanguage\.googleapis\.com\/.*models\/gemini-4-carbon:generateContent$/,
    );
    expect(sent.headers.get("x-goog-api-key")).toBe("k");
    expect(sent.body.systemInstruction.parts[0].text).toBe("s");
    expect(sent.body.contents[0].parts.map((p: object) => Object.keys(p)[0])).toEqual([
      "inlineData",
      "text",
    ]);
    expect(res).toEqual({
      text: "{}",
      stopReason: "end",
      usage: { inputTokens: 7, outputTokens: 7, imageTokens: 437 },
    });
  });

  it.each([
    ["MAX_TOKENS", "max_tokens"],
    ["SAFETY", "refusal"],
    ["PROHIBITED_CONTENT", "refusal"],
  ])("maps finishReason %s to %s", async (finish, expected) => {
    const fetch = fetchReturning(geminiResponse(finish));
    const g = new GoogleAdapter(profile("gemini-4-carbon"), {
      env: { GEMINI_API_KEY: "k" },
      fetch,
    });
    expect((await g.complete({ system: "", prompt: "" })).stopReason).toBe(expected);
  });

  it("treats a blocked prompt as a refusal", async () => {
    const fetch = fetchReturning({
      promptFeedback: { blockReason: "SAFETY" },
      usageMetadata: { promptTokenCount: 3 },
    });
    const g = new GoogleAdapter(profile("gemini-4-carbon"), {
      env: { GEMINI_API_KEY: "k" },
      fetch,
    });
    expect((await g.complete({ system: "", prompt: "" })).stopReason).toBe("refusal");
  });
});

describe("Google Cloud Agent Platform", () => {
  const env = { GOOGLE_CLOUD_PROJECT: "proj" };

  it("sends Claude requests to the project's global endpoint without the Anthropic key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "prepaid");
    const fetch = anthropicFetch(anthropicMessage());
    const a = new AnthropicAdapter(profile("claude-opus-5-5-gcp"), {
      env,
      fetch,
      googleAuthClient,
    });
    const res = await a.complete({ system: "s", prompt: "p", images: [{ label: "full", png }] });
    const sent = sentBody(fetch);
    expect(sent.url).toBe(
      "https://aiplatform.googleapis.com/v1/projects/proj/locations/global/publishers/anthropic/models/claude-opus-5-5:streamRawPredict",
    );
    expect(sent.headers.get("authorization")).toBe("Bearer adc");
    expect(sent.headers.has("x-api-key")).toBe(false);
    expect(sent.body.system).toBe("s");
    expect(res).toEqual({
      text: "{}",
      stopReason: "end",
      usage: { inputTokens: 10, outputTokens: 2, imageTokens: 1334 },
    });
  });

  it("sends Gemini requests to the project's global endpoint without the Gemini key", async () => {
    vi.stubEnv("GEMINI_API_KEY", "prepaid");
    const fetch = fetchReturning(geminiResponse("STOP"));
    const g = new GoogleAdapter(profile("gemini-4-carbon-gcp"), { env, fetch, googleAuthClient });
    const res = await g.complete({ system: "s", prompt: "p", images: [{ label: "full", png }] });
    const sent = sentBody(fetch);
    expect(sent.url).toMatch(
      /^https:\/\/aiplatform\.googleapis\.com\/.*projects\/proj\/locations\/global\/publishers\/google\/models\/gemini-4-carbon:generateContent$/,
    );
    expect(sent.headers.get("authorization")).toBe("Bearer adc");
    expect(sent.headers.has("x-goog-api-key")).toBe(false);
    expect(res).toEqual({
      text: "{}",
      stopReason: "end",
      usage: { inputTokens: 7, outputTokens: 7, imageTokens: 437 },
    });
  });

  it("keeps API-key profiles on the Gemini API when the shell selects Agent Platform", async () => {
    vi.stubEnv("GOOGLE_GENAI_USE_ENTERPRISE", "true");
    const fetch = fetchReturning(geminiResponse("STOP"));
    const g = new GoogleAdapter(profile("gemini-4-carbon"), {
      env: { GEMINI_API_KEY: "k" },
      fetch,
    });
    await g.complete({ system: "", prompt: "p" });
    expect(sentBody(fetch).url).toContain("generativelanguage.googleapis.com");
  });

  it.each(["claude-opus-5-5-gcp", "gemini-4-carbon-gcp"])(
    "%s fails fast when the project env var is missing",
    (id) => {
      expect(requiredEnv(profile(id))).toEqual(["GOOGLE_CLOUD_PROJECT"]);
      expect(() => createAdapter(profile(id), {})).toThrow(/GOOGLE_CLOUD_PROJECT/);
    },
  );

  it.each([
    { apiKeyEnv: "ANTHROPIC_API_KEY" },
    { baseUrl: "https://example.com" },
    { adapter: "openai" },
  ])("rejects a profile that combines googleCloud with %o", (extra) => {
    expect(() => parseProfile({ ...profile("claude-opus-5-5-gcp"), ...extra })).toThrow(
      /invalid capability profile/,
    );
  });
});

describe("maxOutputTokens in a profile", () => {
  it("caps replies from every other adapter, which leave it unset by default", async () => {
    const cap = { maxOutputTokens: 5000 };
    const openai = fetchReturning(openaiCompletion("stop"));
    await new OpenAIAdapter(
      { ...openaiProfile, ...cap },
      { env: { OPENAI_API_KEY: "k" }, fetch: openai },
    ).complete({ system: "", prompt: "" });
    expect(sentBody(openai).body.max_completion_tokens).toBe(5000);

    const google = fetchReturning(geminiResponse("STOP"));
    await new GoogleAdapter(
      { ...profile("gemini-4-carbon"), ...cap },
      { env: { GEMINI_API_KEY: "k" }, fetch: google },
    ).complete({ system: "", prompt: "" });
    expect(sentBody(google).body.generationConfig.maxOutputTokens).toBe(5000);

    const local = fetchReturning(openaiCompletion("stop"));
    vi.stubGlobal("fetch", local);
    await new OpenAICompatibleAdapter({ ...profile("local-ollama"), ...cap }, {}).complete({
      system: "",
      prompt: "",
    });
    expect(sentBody(local).body.max_tokens).toBe(5000);
  });
});

describe("estimateImageTokens", () => {
  const sized = (w: number, h: number) => {
    const b = Buffer.alloc(33);
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return b;
  };

  it("applies the per-image floor for providers that bill small images at a flat rate", () => {
    expect(estimateImageTokens(profile("gemini-4-carbon"), sized(256, 192))).toBe(258);
    expect(estimateImageTokens(profile("claude-opus-5-5"), sized(256, 192))).toBe(66);
  });
});
