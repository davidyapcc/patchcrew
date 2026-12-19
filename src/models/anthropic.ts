// Claude through the official Anthropic SDK. Claude 5-family models think before they answer;
// the whole assistant message (thinking blocks included) goes back into the conversation unchanged.
import Anthropic from "@anthropic-ai/sdk";
import {
  type ChatModel,
  ModelHttpError,
  type ModelRequest,
  type ModelTurn,
  type StopReason,
  type ToolCall,
} from "./types.ts";

export const DEFAULT_ANTHROPIC_MODEL = "claude-haiku-5-5";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** The slice of the SDK client this adapter uses, so tests can pass a fake. */
export interface AnthropicMessagesClient {
  readonly messages: {
    create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
  };
}

export interface AnthropicModelOptions {
  readonly model?: string;
  readonly effort?: Effort;
  readonly client?: AnthropicMessagesClient;
  /** The SDK's own retries. Set 0 when a resilient wrapper does the retrying. Default 2. */
  readonly maxRetries?: number;
}

export function createAnthropicModel(options: AnthropicModelOptions = {}): ChatModel {
  const model = options.model ?? DEFAULT_ANTHROPIC_MODEL;
  const effort = options.effort ?? "medium";
  const client = options.client ?? new Anthropic({ maxRetries: options.maxRetries ?? 2 });
  return {
    id: `anthropic:${model}`,
    async complete(request: ModelRequest): Promise<ModelTurn> {
      let response: Anthropic.Message;
      try {
        response = await client.messages.create({
          model,
          max_tokens: request.maxTokens,
          system: request.system,
          tools: [...request.tools],
          messages: [...request.messages],
          output_config: { effort },
          // Agent loops resend a growing prefix every turn; cache it.
          cache_control: { type: "ephemeral" },
        });
      } catch (error) {
        // A connection error is an APIError with no status: report it as 0 so it can be retried.
        if (error instanceof Anthropic.APIError) {
          throw new ModelHttpError("Anthropic", error.status ?? 0, error.message);
        }
        throw error;
      }
      const toolCalls: ToolCall[] = [];
      let text = "";
      for (const block of response.content) {
        if (block.type === "text") text += block.text;
        if (block.type === "tool_use") {
          toolCalls.push({ id: block.id, name: block.name, input: block.input });
        }
      }
      return {
        message: { role: "assistant", content: response.content },
        text,
        toolCalls,
        stopReason: mapStopReason(response.stop_reason),
        usage: {
          inputTokens: response.usage.input_tokens,
          outputTokens: response.usage.output_tokens,
          cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
        },
      };
    },
  };
}

function mapStopReason(reason: Anthropic.Message["stop_reason"]): StopReason {
  switch (reason) {
    case "end_turn":
    case "tool_use":
    case "max_tokens":
    case "refusal":
      return reason;
    default:
      return "other";
  }
}
