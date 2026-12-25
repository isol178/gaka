import Anthropic from "@anthropic-ai/sdk";
import { AnthropicVertex, type ClientOptions as VertexOptions } from "@anthropic-ai/vertex-sdk";
import { FinishReason, GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import {
  type CapabilityProfile,
  type ModelAdapter,
  type ModelRequest,
  type ModelResponse,
  requestImageTokens,
} from "./types.ts";

/**
 * Adapters for providers with an official SDK. The SDK stays inside the adapter: the harness
 * still only sees "text (+ images) in, text out", so models remain interchangeable.
 */

function requireKey(profile: CapabilityProfile, env: NodeJS.ProcessEnv): string {
  const name = profile.apiKeyEnv;
  const key = name ? env[name] : undefined;
  if (!name || !key)
    throw new Error(`profile '${profile.id}' needs env ${name ?? "(apiKeyEnv unset)"}`);
  return key;
}

/** Project and location for a profile that goes through Agent Platform. */
function requireGoogleCloud(
  profile: CapabilityProfile,
  env: NodeJS.ProcessEnv,
): { project: string; location: string } | undefined {
  if (profile.googleCloud === undefined) return undefined;
  const { projectEnv, location } = profile.googleCloud;
  const project = env[projectEnv];
  if (!project) throw new Error(`profile '${profile.id}' needs env ${projectEnv}`);
  return { project, location };
}

export interface SdkOptions {
  env?: NodeJS.ProcessEnv;
  /** Injected for tests; production uses the global fetch. */
  fetch?: typeof fetch;
  /** Injected for tests; production uses Application Default Credentials. */
  googleAuthClient?: NonNullable<VertexOptions["authClient"]>;
}

const ANTHROPIC_DEFAULT_OUTPUT = 16_000;

export class AnthropicAdapter implements ModelAdapter {
  private readonly client: Pick<Anthropic, "messages"> | Pick<AnthropicVertex, "messages">;

  constructor(
    readonly profile: CapabilityProfile,
    opts: SdkOptions = {},
  ) {
    const env = opts.env ?? process.env;
    const cloud = requireGoogleCloud(profile, env);
    this.client = cloud
      ? new AnthropicVertex({
          projectId: cloud.project,
          region: cloud.location,
          ...(opts.fetch ? { fetch: opts.fetch } : {}),
          ...(opts.googleAuthClient ? { authClient: opts.googleAuthClient } : {}),
        })
      : new Anthropic({
          apiKey: requireKey(profile, env),
          ...(profile.baseUrl ? { baseURL: profile.baseUrl } : {}),
          ...(opts.fetch ? { fetch: opts.fetch } : {}),
        });
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    // No server-side refusal fallback: in a benchmark harness a silent switch to another model
    // would mislabel results. A refusal is surfaced as stopReason "refusal" instead.
    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model: this.profile.model,
      max_tokens: req.maxOutputTokens ?? this.profile.maxOutputTokens ?? ANTHROPIC_DEFAULT_OUTPUT,
      system: req.system,
      messages: [
        {
          role: "user",
          content: [
            ...(req.images ?? []).map((img) => ({
              type: "image" as const,
              source: {
                type: "base64" as const,
                media_type: "image/png" as const,
                data: img.png.toString("base64"),
              },
            })),
            { type: "text" as const, text: req.prompt },
          ],
        },
      ],
    };
    // With onText, the same request is streamed and the final message is read at the end, so the
    // response is the same either way; only the pieces of text arrive earlier. A high output cap
    // is streamed too: the SDK refuses to wait for a reply that could take over 10 minutes.
    let res: Anthropic.Message;
    const onText = req.onText;
    if (onText !== undefined || params.max_tokens > ANTHROPIC_DEFAULT_OUTPUT) {
      const stream = this.client.messages.stream(params);
      if (onText !== undefined) stream.on("text", (delta) => onText(delta));
      res = await stream.finalMessage();
    } else {
      res = await this.client.messages.create(params);
    }
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const stop = res.stop_reason;
    return {
      text,
      stopReason:
        stop === "max_tokens" || stop === "model_context_window_exceeded"
          ? "max_tokens"
          : stop === "refusal"
            ? "refusal"
            : stop === "end_turn"
              ? "end"
              : "other",
      usage: {
        inputTokens: res.usage.input_tokens,
        outputTokens: res.usage.output_tokens,
        imageTokens: requestImageTokens(this.profile, req),
      },
    };
  }
}

export class OpenAIAdapter implements ModelAdapter {
  private readonly client: OpenAI;

  constructor(
    readonly profile: CapabilityProfile,
    opts: SdkOptions = {},
  ) {
    const env = opts.env ?? process.env;
    this.client = new OpenAI({
      apiKey: requireKey(profile, env),
      ...(profile.baseUrl ? { baseURL: profile.baseUrl } : {}),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const maxOutput = req.maxOutputTokens ?? this.profile.maxOutputTokens;
    const res = await this.client.chat.completions.create({
      model: this.profile.model,
      ...(maxOutput ? { max_completion_tokens: maxOutput } : {}),
      messages: [
        { role: "system", content: req.system },
        {
          role: "user",
          content: [
            { type: "text", text: req.prompt },
            ...(req.images ?? []).map((img) => ({
              type: "image_url" as const,
              image_url: { url: `data:image/png;base64,${img.png.toString("base64")}` },
            })),
          ],
        },
      ],
    });
    const choice = res.choices[0];
    const finish = choice?.finish_reason;
    return {
      text: choice?.message.content ?? "",
      stopReason:
        finish === "length"
          ? "max_tokens"
          : finish === "content_filter"
            ? "refusal"
            : finish === "stop"
              ? "end"
              : "other",
      usage: {
        inputTokens: res.usage?.prompt_tokens ?? 0,
        outputTokens: res.usage?.completion_tokens ?? 0,
        imageTokens: requestImageTokens(this.profile, req),
      },
    };
  }
}

const GOOGLE_REFUSALS = new Set<string>([
  FinishReason.SAFETY,
  FinishReason.RECITATION,
  FinishReason.BLOCKLIST,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.SPII,
]);

export class GoogleAdapter implements ModelAdapter {
  private readonly client: GoogleGenAI;

  constructor(
    readonly profile: CapabilityProfile,
    opts: SdkOptions = {},
  ) {
    const env = opts.env ?? process.env;
    const cloud = requireGoogleCloud(profile, env);
    this.client = new GoogleGenAI({
      // An explicit project makes the SDK ignore GEMINI_API_KEY / GOOGLE_API_KEY in the environment.
      ...(cloud
        ? {
            enterprise: true,
            ...cloud,
            ...(opts.googleAuthClient
              ? { googleAuthOptions: { authClient: opts.googleAuthClient } }
              : {}),
          }
        : { enterprise: false, apiKey: requireKey(profile, env) }),
      httpOptions: {
        ...(profile.baseUrl ? { baseUrl: profile.baseUrl } : {}),
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
      },
    });
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const maxOutput = req.maxOutputTokens ?? this.profile.maxOutputTokens;
    const res = await this.client.models.generateContent({
      model: this.profile.model,
      contents: [
        {
          role: "user",
          parts: [
            ...(req.images ?? []).map((img) => ({
              inlineData: { mimeType: "image/png", data: img.png.toString("base64") },
            })),
            { text: req.prompt },
          ],
        },
      ],
      config: {
        systemInstruction: req.system,
        ...(maxOutput ? { maxOutputTokens: maxOutput } : {}),
      },
    });
    const finish = res.candidates?.[0]?.finishReason;
    const blocked = res.promptFeedback?.blockReason !== undefined;
    const u = res.usageMetadata;
    return {
      text: res.text ?? "",
      stopReason:
        blocked || (finish !== undefined && GOOGLE_REFUSALS.has(finish))
          ? "refusal"
          : finish === FinishReason.MAX_TOKENS
            ? "max_tokens"
            : finish === FinishReason.STOP
              ? "end"
              : "other",
      usage: {
        inputTokens: u?.promptTokenCount ?? 0,
        // Thinking tokens are billed as output.
        outputTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
        imageTokens: requestImageTokens(this.profile, req),
      },
    };
  }
}
