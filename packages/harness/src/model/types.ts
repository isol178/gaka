/**
 * The only contract Gaka requires from a model: text (+ optional images) in, text out.
 * No vendor tool-calling or structured-output features are assumed (concept section 7.1).
 */
export interface ImageInput {
  /** Why this image is shown, e.g. "thumbnail" or "crop:sky". Used for budgeting and logs. */
  label: string;
  png: Buffer;
}

export interface ModelRequest {
  system: string;
  prompt: string;
  images?: ImageInput[];
  maxOutputTokens?: number;
  /**
   * Optional streaming. An adapter that can stream calls this with each piece of text as it
   * arrives, then returns the same complete response it would return without it. Adapters that
   * cannot stream ignore it, and the harness shows the finished reply instead (brush replay).
   */
  onText?: (delta: string) => void;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** Harness-side estimate from the capability profile; providers rarely report it separately. */
  imageTokens: number;
}

export interface ModelResponse {
  text: string;
  usage: Usage;
  /** Normalized reason the model stopped. "max_tokens" means the reply was cut off. */
  stopReason?: "end" | "max_tokens" | "refusal" | "other";
}

export interface ModelAdapter {
  readonly profile: CapabilityProfile;
  complete(req: ModelRequest): Promise<ModelResponse>;
}

/** Capability profile (concept section 7.2), loaded from config/models/*.json. */
export interface CapabilityProfile {
  id: string;
  /** SDK adapters for providers that ship one; "openai-compatible" is plain HTTP for those that do not; "mailbox" asks through files. */
  adapter: "scripted" | "anthropic" | "openai" | "google" | "openai-compatible" | "mailbox";
  model: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  /**
   * Reach the model through Google Cloud's Agent Platform (formerly Vertex AI) instead of the
   * provider's own API. Billed to the project; authenticated with Application Default Credentials,
   * so it excludes apiKeyEnv. The location is fixed here because it changes the price.
   */
  googleCloud?: { projectEnv: string; location: string };
  vision: boolean;
  /** Image input cost scales with pixel count; the observer budgets per image size with this. */
  imageTokensPerMegapixel: number;
  /** Floor per image, for providers that bill small images at a flat rate (e.g. Gemini). */
  imageTokensMinPerImage?: number;
  contextTokens: number;
  /**
   * Output-token cap per reply, thinking included. Lower it to bound what one reply can cost.
   * Unset: the adapter's default.
   */
  maxOutputTokens?: number;
  pricing: { inputPerMTok: number; outputPerMTok: number };
}

/** Env vars that must be set before the profile can be used. */
export function requiredEnv(profile: CapabilityProfile): string[] {
  return [profile.apiKeyEnv, profile.googleCloud?.projectEnv].filter((n) => n !== undefined);
}

/** Reads width/height from a PNG IHDR chunk (bytes 16..24). */
export function pngSize(png: Buffer): { width: number; height: number } {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

export function estimateImageTokens(profile: CapabilityProfile, png: Buffer): number {
  const { width, height } = pngSize(png);
  const scaled = Math.ceil(((width * height) / 1_000_000) * profile.imageTokensPerMegapixel);
  return Math.max(profile.imageTokensMinPerImage ?? 0, scaled);
}

/** Estimated image tokens for all images in a request. */
export function requestImageTokens(profile: CapabilityProfile, req: ModelRequest): number {
  return (req.images ?? []).reduce((n, im) => n + estimateImageTokens(profile, im.png), 0);
}

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    imageTokens: a.imageTokens + b.imageTokens,
  };
}

export const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, imageTokens: 0 };

/** USD for a usage at a price. Image tokens are not added: providers count them in the input. */
export function costUsd(profile: Pick<CapabilityProfile, "pricing">, u: Usage): number {
  return (
    (u.inputTokens * profile.pricing.inputPerMTok +
      u.outputTokens * profile.pricing.outputPerMTok) /
    1_000_000
  );
}
