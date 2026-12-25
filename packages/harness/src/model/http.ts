import {
  type CapabilityProfile,
  type ModelAdapter,
  type ModelRequest,
  type ModelResponse,
  requestImageTokens,
} from "./types.ts";

function apiKey(profile: CapabilityProfile, env: NodeJS.ProcessEnv): string | undefined {
  if (profile.apiKeyEnv === undefined) return undefined;
  const key = env[profile.apiKeyEnv];
  if (!key) throw new Error(`profile '${profile.id}' needs env ${profile.apiKeyEnv}`);
  return key;
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<unknown> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`);
  return res.json();
}

/**
 * Plain-HTTP adapter for OpenAI-compatible servers that have no SDK of their own (Ollama, vLLM,
 * llama.cpp server, ...). Providers with an official SDK use the adapters in sdk.ts.
 */
export class OpenAICompatibleAdapter implements ModelAdapter {
  private readonly key: string | undefined;
  private readonly baseUrl: string;

  /** Fails fast, like the SDK adapters: configuration errors surface before any call is billed. */
  constructor(
    readonly profile: CapabilityProfile,
    env: NodeJS.ProcessEnv = process.env,
  ) {
    // OpenAI itself goes through OpenAIAdapter (sdk.ts); plain HTTP is only for servers without an SDK.
    if (!profile.baseUrl)
      throw new Error(`profile '${profile.id}' (openai-compatible) needs baseUrl`);
    this.baseUrl = profile.baseUrl.replace(/\/$/, "");
    this.key = apiKey(profile, env);
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const content = [
      { type: "text", text: req.prompt },
      ...(req.images ?? []).map((img) => ({
        type: "image_url",
        image_url: { url: `data:image/png;base64,${img.png.toString("base64")}` },
      })),
    ];
    const maxOutput = req.maxOutputTokens ?? this.profile.maxOutputTokens;
    const body = {
      model: this.profile.model,
      messages: [
        { role: "system", content: req.system },
        { role: "user", content },
      ],
      ...(maxOutput ? { max_tokens: maxOutput } : {}),
    };
    const json = (await postJson(
      `${this.baseUrl}/chat/completions`,
      this.key ? { authorization: `Bearer ${this.key}` } : {},
      body,
    )) as {
      choices: { message: { content: string | null }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const finish = json.choices[0]?.finish_reason;
    return {
      text: json.choices[0]?.message.content ?? "",
      stopReason:
        finish === "length" ? "max_tokens" : finish === "content_filter" ? "refusal" : "end",
      usage: {
        inputTokens: json.usage?.prompt_tokens ?? 0,
        outputTokens: json.usage?.completion_tokens ?? 0,
        imageTokens: requestImageTokens(this.profile, req),
      },
    };
  }
}
