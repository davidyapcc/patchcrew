// A deterministic stand-in for a real model, used in CI and tests: a policy decides each turn from
// the conversation so far. It can also throw provider errors to exercise failure handling.
import type Anthropic from "@anthropic-ai/sdk";
import type { ChatModel, ModelRequest, ModelTurn, ToolCall } from "./types.ts";

export interface ScriptedStep {
  readonly text?: string;
  readonly toolCalls?: readonly { readonly name: string; readonly input: unknown }[];
}

/** Decides the next step. `turn` counts this model's earlier replies in the conversation. */
export type ScriptedPolicy = (
  request: ModelRequest,
  turn: number,
) => ScriptedStep | Promise<ScriptedStep>;

export interface ScriptedModelOptions {
  /** Price each turn as this model would be priced (simulated spend for budget and chaos tests). */
  readonly pricedAs?: string;
}

export function createScriptedModel(
  name: string,
  policy: ScriptedPolicy,
  options: ScriptedModelOptions = {},
): ChatModel {
  let callCounter = 0;
  return {
    id: `scripted:${name}`,
    async complete(request: ModelRequest): Promise<ModelTurn> {
      const turn = request.messages.filter((m) => m.role === "assistant").length;
      const step = await policy(request, turn);
      const toolCalls: ToolCall[] = (step.toolCalls ?? []).map((call) => ({
        id: `call_${++callCounter}`,
        name: call.name,
        input: call.input,
      }));
      const content: Anthropic.ContentBlockParam[] = [];
      if (step.text) content.push({ type: "text", text: step.text });
      for (const call of toolCalls) {
        content.push({ type: "tool_use", id: call.id, name: call.name, input: call.input });
      }
      const promptChars = JSON.stringify(request.messages).length + request.system.length;
      return {
        message: { role: "assistant", content },
        text: step.text ?? "",
        toolCalls,
        stopReason: toolCalls.length > 0 ? "tool_use" : "end_turn",
        // Rough token counts (4 characters a token) so budgets behave as they would live.
        usage: {
          inputTokens: Math.ceil(promptChars / 4),
          outputTokens: Math.ceil(JSON.stringify(content).length / 4),
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        ...(options.pricedAs ? { model: options.pricedAs } : {}),
      };
    },
  };
}
