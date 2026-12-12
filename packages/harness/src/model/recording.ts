import type { ScriptedTurn } from "./scripted.ts";
import type { ModelAdapter, ModelRequest, ModelResponse } from "./types.ts";

/**
 * Wraps any adapter and keeps each reply as a scripted turn, so a real run can be replayed
 * offline with ScriptedAdapter. Recording costs nothing extra: it only copies what came back.
 * Calls that throw are not recorded (there is no reply to replay).
 */
export class RecordingAdapter implements ModelAdapter {
  readonly turns: ScriptedTurn[] = [];

  constructor(private readonly inner: ModelAdapter) {}

  get profile() {
    return this.inner.profile;
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const res = await this.inner.complete(req);
    this.turns.push({
      text: res.text,
      usage: { inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens },
      ...(res.stopReason && res.stopReason !== "end" ? { stopReason: res.stopReason } : {}),
    });
    return res;
  }
}

/** The replay-tier cassette format (evals/cassettes/*.json). */
export interface Cassette {
  description: string;
  planner?: ScriptedTurn[];
  painter: ScriptedTurn[];
  critic: ScriptedTurn[];
}

export function toCassette(
  description: string,
  roles: { planner?: RecordingAdapter; painter: RecordingAdapter; critic: RecordingAdapter },
): Cassette {
  return {
    description,
    ...(roles.planner ? { planner: roles.planner.turns } : {}),
    painter: roles.painter.turns,
    critic: roles.critic.turns,
  };
}
