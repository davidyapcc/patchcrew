// The tool-use loop every agent role runs: ask the model, run the tools it calls, send the results
// back, and stop on finish, on the turn or cost budget, or when the model stops making progress.
import type Anthropic from "@anthropic-ai/sdk";
import { costUsd } from "../models/pricing.ts";
import {
  addUsage,
  type ChatModel,
  type MessageParam,
  ModelHttpError,
  type ToolCall,
  type ToolDefinition,
  totalInputTokens,
  type Usage,
  ZERO_USAGE,
} from "../models/types.ts";
import { ATTR, inSpan, providerOf } from "../telemetry/tracing.ts";
import type { ToolOutcome } from "./tools.ts";

export interface Budget {
  /** Model calls allowed in this loop. */
  readonly maxTurns: number;
  /** Spend allowed in this loop, checked before each call. */
  readonly maxUsd: number;
  /** max_tokens for each model call. */
  readonly maxTokensPerTurn: number;
}

export const DEFAULT_BUDGET: Budget = { maxTurns: 25, maxUsd: 0.1, maxTokensPerTurn: 16_000 };

export type LoopStopReason = "finished" | "max_turns" | "budget" | "no_progress" | "model_error";

export interface LoopResult {
  readonly stopReason: LoopStopReason;
  /** The value the final tool returned, when the loop stopped on it. */
  readonly final?: unknown;
  readonly turns: number;
  readonly toolCalls: number;
  readonly usage: Usage;
  readonly costUsd: number;
  readonly error?: string;
  readonly messages: readonly MessageParam[];
}

export interface TurnRecord {
  /** 1 for the first model call of the loop. */
  readonly turn: number;
  readonly model: string;
  readonly usage: Usage;
  readonly costUsd: number;
}

export interface LoopOptions {
  readonly model: ChatModel;
  readonly system: string;
  readonly prompt: string;
  readonly tools: readonly ToolDefinition[];
  readonly execute: (call: ToolCall) => Promise<ToolOutcome>;
  readonly budget?: Budget;
  /** Sent when the model replies without calling a tool. */
  readonly nudge?: string;
  /**
   * Called after every model call, before its tools run. The orchestrator records spend here and
   * throws to stop a step whose lease is gone or whose run is over budget; the error propagates.
   */
  readonly onTurn?: (record: TurnRecord) => Promise<void>;
  /** Names the agent in traces (the crew role, or "single"). */
  readonly agentName?: string;
}

export const DEFAULT_NUDGE = "Use the tools to make progress. Call finish when the fix is done.";

/** Replies in a row with no tool call before the loop gives up. */
const MAX_IDLE_REPLIES = 2;

export function runAgentLoop(options: LoopOptions): Promise<LoopResult> {
  const agent = options.agentName ?? "agent";
  return inSpan(
    `invoke_agent ${agent}`,
    {
      [ATTR.operation]: "invoke_agent",
      [ATTR.agentName]: agent,
      [ATTR.provider]: providerOf(options.model.id),
      [ATTR.requestModel]: options.model.id,
    },
    async (span) => {
      const result = await loop(options);
      span.setAttributes({
        [ATTR.outcome]: result.stopReason,
        [ATTR.costUsd]: result.costUsd,
        "patchcrew.turns": result.turns,
        "patchcrew.tool_calls": result.toolCalls,
      });
      return result;
    },
  );
}

async function loop(options: LoopOptions): Promise<LoopResult> {
  const budget = options.budget ?? DEFAULT_BUDGET;
  const messages: MessageParam[] = [{ role: "user", content: options.prompt }];
  let usage = ZERO_USAGE;
  let spent = 0;
  let turns = 0;
  let toolCalls = 0;
  let idleReplies = 0;
  const result = (stopReason: LoopStopReason, extra: Partial<LoopResult> = {}): LoopResult => ({
    stopReason,
    turns,
    toolCalls,
    usage,
    costUsd: spent,
    messages,
    ...extra,
  });

  while (turns < budget.maxTurns) {
    if (spent >= budget.maxUsd) return result("budget");
    let turn: Awaited<ReturnType<ChatModel["complete"]>>;
    try {
      turn = await inSpan(
        `chat ${options.model.id}`,
        {
          [ATTR.operation]: "chat",
          [ATTR.provider]: providerOf(options.model.id),
          [ATTR.requestModel]: options.model.id,
        },
        async (span) => {
          const answer = await options.model.complete({
            system: options.system,
            tools: options.tools,
            messages,
            maxTokens: budget.maxTokensPerTurn,
          });
          const model = answer.model ?? options.model.id;
          span.setAttributes({
            [ATTR.responseModel]: model,
            [ATTR.inputTokens]: totalInputTokens(answer.usage),
            [ATTR.outputTokens]: answer.usage.outputTokens,
            [ATTR.costUsd]: costUsd(model, answer.usage),
          });
          return answer;
        },
      );
    } catch (error) {
      if (error instanceof ModelHttpError) return result("model_error", { error: error.message });
      throw error;
    }
    turns++;
    const model = turn.model ?? options.model.id;
    const cost = costUsd(model, turn.usage);
    usage = addUsage(usage, turn.usage);
    spent += cost;
    messages.push(turn.message);
    await options.onTurn?.({ turn: turns, model, usage: turn.usage, costUsd: cost });

    if (turn.toolCalls.length === 0) {
      idleReplies++;
      if (idleReplies >= MAX_IDLE_REPLIES) return result("no_progress");
      messages.push({
        role: "user",
        content:
          turn.stopReason === "max_tokens"
            ? "Your reply was cut off. Make smaller edits, and use the tools to act."
            : (options.nudge ?? DEFAULT_NUDGE),
      });
      continue;
    }
    idleReplies = 0;

    // Every result goes back in one user message, in the order the calls were made.
    const results: Anthropic.ToolResultBlockParam[] = [];
    let final: unknown;
    let finished = false;
    for (const call of turn.toolCalls) {
      toolCalls++;
      const outcome = await inSpan(
        `execute_tool ${call.name}`,
        {
          [ATTR.operation]: "execute_tool",
          [ATTR.toolName]: call.name,
          [ATTR.toolCallId]: call.id,
        },
        async (span) => {
          const done = await options.execute(call);
          if (done.isError) span.setAttribute("error.type", "tool_error");
          return done;
        },
      );
      results.push({
        type: "tool_result",
        tool_use_id: call.id,
        content: outcome.content,
        ...(outcome.isError ? { is_error: true } : {}),
      });
      if (outcome.final !== undefined) {
        final = outcome.final;
        finished = true;
      }
    }
    messages.push({ role: "user", content: results });
    if (finished) return result("finished", { final });
  }
  return result("max_turns");
}
