// Open-weight models on the local machine through Ollama's OpenAI-compatible Chat Completions
// endpoint: no API key, no per-call cost. Converts to and from the Anthropic message shape.
import type Anthropic from "@anthropic-ai/sdk";
import * as z from "zod";
import {
  type ChatModel,
  type MessageParam,
  ModelHttpError,
  type ModelRequest,
  type ModelTurn,
  type StopReason,
  type ToolCall,
} from "./types.ts";

export const DEFAULT_OLLAMA_MODEL = "qwen3:14b";
export const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434/v1";

export interface OllamaModelOptions {
  readonly model?: string;
  readonly baseUrl?: string;
  readonly fetchFn?: typeof fetch;
}

const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable().optional(),
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string(),
                function: z.object({ name: z.string(), arguments: z.string() }),
              }),
            )
            .optional(),
        }),
      }),
    )
    .min(1),
  usage: z
    .object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() })
    .optional(),
});

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

export function createOllamaModel(options: OllamaModelOptions = {}): ChatModel {
  const model = options.model ?? DEFAULT_OLLAMA_MODEL;
  const url = `${(options.baseUrl ?? DEFAULT_OLLAMA_BASE_URL).replace(/\/+$/, "")}/chat/completions`;
  const fetchFn = options.fetchFn ?? fetch;
  return {
    id: `ollama:${model}`,
    async complete(request: ModelRequest): Promise<ModelTurn> {
      let response: Response;
      try {
        response = await fetchFn(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            max_tokens: request.maxTokens,
            messages: toChatMessages(request.system, request.messages),
            tools: request.tools.map((tool) => ({
              type: "function",
              function: {
                name: tool.name,
                description: tool.description ?? "",
                parameters: tool.input_schema,
              },
            })),
          }),
        });
      } catch (error) {
        // No response at all (server down, connection reset): status 0, so it can be retried.
        throw new ModelHttpError("Ollama", 0, (error as Error).message);
      }
      if (!response.ok) {
        throw new ModelHttpError("Ollama", response.status, await response.text());
      }
      const parsed = responseSchema.parse(await response.json());
      const choice = parsed.choices[0] as (typeof parsed.choices)[number];
      const text = stripReasoning(choice.message.content ?? "");
      const toolCalls: ToolCall[] = (choice.message.tool_calls ?? []).map((call) => ({
        id: call.id,
        name: call.function.name,
        input: parseArguments(call.function.arguments),
      }));
      const content: Anthropic.ContentBlockParam[] = [];
      if (text !== "") content.push({ type: "text", text });
      for (const call of toolCalls) {
        content.push({ type: "tool_use", id: call.id, name: call.name, input: call.input });
      }
      return {
        message: { role: "assistant", content },
        text,
        toolCalls,
        stopReason: mapFinishReason(choice.finish_reason, toolCalls.length > 0),
        usage: {
          inputTokens: parsed.usage?.prompt_tokens ?? 0,
          outputTokens: parsed.usage?.completion_tokens ?? 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      };
    },
  };
}

/** Converts Anthropic-shaped messages to Chat Completions messages. Thinking blocks are dropped. */
export function toChatMessages(system: string, messages: readonly MessageParam[]): ChatMessage[] {
  const out: ChatMessage[] = [{ role: "system", content: system }];
  for (const message of messages) {
    if (typeof message.content === "string") {
      out.push(
        message.role === "user"
          ? { role: "user", content: message.content }
          : { role: "assistant", content: message.content },
      );
      continue;
    }
    if (message.role === "assistant") {
      let text = "";
      const toolCalls: NonNullable<Extract<ChatMessage, { role: "assistant" }>["tool_calls"]> = [];
      for (const block of message.content) {
        if (block.type === "text") text += block.text;
        if (block.type === "tool_use") {
          toolCalls.push({
            id: block.id,
            type: "function",
            function: { name: block.name, arguments: JSON.stringify(block.input) },
          });
        }
      }
      out.push({
        role: "assistant",
        content: text === "" ? null : text,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }
    let text = "";
    for (const block of message.content) {
      if (block.type === "tool_result") {
        const content =
          typeof block.content === "string"
            ? block.content
            : (block.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
        out.push({ role: "tool", tool_call_id: block.tool_use_id, content });
      } else if (block.type === "text") {
        text += block.text;
      }
    }
    if (text !== "") out.push({ role: "user", content: text });
  }
  return out;
}

/** Qwen3 and DeepSeek-R1 put their reasoning in the answer between <think> tags. */
export function stripReasoning(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw === "" ? "{}" : raw);
  } catch {
    // Left for the tool layer to reject with a clear error the model can act on.
    return { __invalid_json: raw };
  }
}

function mapFinishReason(reason: string | null | undefined, hasToolCalls: boolean): StopReason {
  if (hasToolCalls) return "tool_use";
  if (reason === "stop") return "end_turn";
  if (reason === "length") return "max_tokens";
  return "other";
}
