// The provider-neutral model interface every agent uses. Messages use the Anthropic Messages shape
// as the common format; other providers convert to and from it.
import type Anthropic from "@anthropic-ai/sdk";

export type MessageParam = Anthropic.MessageParam;
export type ToolDefinition = Anthropic.Tool;

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export const ZERO_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  };
}

/** Every input token the model read, cached or not (Anthropic reports cached input separately). */
export function totalInputTokens(usage: Usage): number {
  return usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
}

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "other";

export interface ModelTurn {
  /** The assistant message to append to the conversation, exactly as the provider returned it. */
  readonly message: MessageParam;
  readonly text: string;
  readonly toolCalls: readonly ToolCall[];
  readonly stopReason: StopReason;
  readonly usage: Usage;
  /** The model that answered, when it differs from the ChatModel's id (a fallback). Priced by it. */
  readonly model?: string;
}

export interface ModelRequest {
  readonly system: string;
  readonly tools: readonly ToolDefinition[];
  readonly messages: readonly MessageParam[];
  readonly maxTokens: number;
}

export interface ChatModel {
  /** Provider and model, e.g. "anthropic:claude-haiku-5-5". */
  readonly id: string;
  complete(request: ModelRequest): Promise<ModelTurn>;
}

/**
 * An HTTP error from a provider, keeping the status so callers can tell outages from bugs.
 * Status 0 means the request never got a response (connection refused, reset, DNS).
 */
export class ModelHttpError extends Error {
  readonly status: number;

  constructor(provider: string, status: number, body: string) {
    super(`${provider} API error (${status}): ${body.slice(0, 500)}`);
    this.name = "ModelHttpError";
    this.status = status;
  }
}
