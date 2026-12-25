import {
  type CapabilityProfile,
  type ModelAdapter,
  type ModelRequest,
  type ModelResponse,
  requestImageTokens,
} from "./types.ts";

export interface ScriptedTurn {
  text: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  /** Omitted for a normal end of reply. Recorded so refusals and cut-off replies replay faithfully. */
  stopReason?: "max_tokens" | "refusal" | "other";
  /** Set when the call failed instead of returning a reply; the replay throws this message. */
  error?: string;
}

/**
 * Replays canned responses in order. Used by unit tests and replay evals so the full loop
 * (retries, budgeting, layer replacement) is exercised in CI without network or secrets.
 */
export class ScriptedAdapter implements ModelAdapter {
  readonly requests: ModelRequest[] = [];
  private cursor = 0;

  constructor(
    readonly profile: CapabilityProfile,
    private readonly turns: ScriptedTurn[],
    /** When set, replies are also streamed to `onText` in pieces of this many characters. */
    private readonly opts: { streamChunkChars?: number } = {},
  ) {}

  async complete(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(req);
    const turn = this.turns[this.cursor++];
    if (turn === undefined) {
      throw new Error(`scripted adapter '${this.profile.id}' ran out of turns at #${this.cursor}`);
    }
    if (turn.error !== undefined) throw new Error(turn.error);
    const chunk = this.opts.streamChunkChars;
    if (chunk !== undefined && chunk > 0 && req.onText !== undefined) {
      for (let i = 0; i < turn.text.length; i += chunk) req.onText(turn.text.slice(i, i + chunk));
    }
    const imageTokens = requestImageTokens(this.profile, req);
    return {
      text: turn.text,
      usage: {
        inputTokens:
          turn.usage?.inputTokens ??
          Math.ceil((req.system.length + req.prompt.length) / 4) + imageTokens,
        outputTokens: turn.usage?.outputTokens ?? Math.ceil(turn.text.length / 4),
        imageTokens,
      },
      ...(turn.stopReason ? { stopReason: turn.stopReason } : {}),
    };
  }

  get remaining(): number {
    return this.turns.length - this.cursor;
  }
}
