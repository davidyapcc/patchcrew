import { describe, expect, it } from "vitest";
import { DEFAULT_BUDGET, runAgentLoop } from "../src/agents/loop.ts";
import type { ToolOutcome } from "../src/agents/tools.ts";
import { createScriptedModel, type ScriptedPolicy } from "../src/models/scripted.ts";
import { type ChatModel, ModelHttpError } from "../src/models/types.ts";

const finish = { toolCalls: [{ name: "finish", input: { summary: "done" } }] };
const echo = async (c: { name: string; input: unknown }): Promise<ToolOutcome> =>
  c.name === "finish"
    ? { content: "Finished.", isError: false, final: { summary: "done" } }
    : { content: `ran ${c.name}`, isError: c.name === "bad" };

const run = (model: ChatModel, budget = DEFAULT_BUDGET) =>
  runAgentLoop({ model, system: "s", prompt: "p", tools: [], execute: echo, budget });

describe("runAgentLoop", () => {
  it("stops when the agent finishes and sends all results in one message", async () => {
    const policy: ScriptedPolicy = (_r, turn) =>
      turn === 0
        ? {
            toolCalls: [
              { name: "a", input: {} },
              { name: "bad", input: {} },
            ],
          }
        : finish;
    const result = await run(createScriptedModel("t", policy));
    expect(result).toMatchObject({
      stopReason: "finished",
      final: { summary: "done" },
      turns: 2,
      toolCalls: 3,
    });
    const firstResults = result.messages[2];
    expect(firstResults?.role).toBe("user");
    expect(firstResults?.content).toEqual([
      { type: "tool_result", tool_use_id: "call_1", content: "ran a" },
      { type: "tool_result", tool_use_id: "call_2", content: "ran bad", is_error: true },
    ]);
  });

  it("stops at the turn limit", async () => {
    const model = createScriptedModel("t", () => ({ toolCalls: [{ name: "a", input: {} }] }));
    const result = await run(model, { ...DEFAULT_BUDGET, maxTurns: 3 });
    expect(result).toMatchObject({ stopReason: "max_turns", turns: 3 });
  });

  it("stops before a call once the cost budget is spent", async () => {
    const inner = createScriptedModel("t", () => ({ toolCalls: [{ name: "a", input: {} }] }));
    const priced: ChatModel = {
      id: "anthropic:claude-haiku-5-5",
      complete: async (req) => ({
        ...(await inner.complete(req)),
        usage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }),
    };
    const result = await run(priced, { ...DEFAULT_BUDGET, maxUsd: 0.25 });
    expect(result.stopReason).toBe("budget");
    expect(result.turns).toBe(3);
    expect(result.costUsd).toBeCloseTo(0.3);
  });

  it("nudges once, then gives up on a model that never calls a tool", async () => {
    const result = await run(createScriptedModel("t", () => ({ text: "thinking out loud" })));
    expect(result).toMatchObject({ stopReason: "no_progress", turns: 2 });
    expect(result.messages[2]).toEqual({
      role: "user",
      content: "Use the tools to make progress. Call finish when the fix is done.",
    });
  });

  it("tells a cut-off model to make smaller edits", async () => {
    const model: ChatModel = {
      id: "scripted:cut",
      complete: async () => ({
        message: { role: "assistant", content: "partial" },
        text: "partial",
        toolCalls: [],
        stopReason: "max_tokens",
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }),
    };
    const result = await run(model);
    expect(result.messages[2]?.content).toContain("cut off");
  });

  it("recovers from one idle reply", async () => {
    const policy: ScriptedPolicy = (_r, turn) => (turn === 0 ? { text: "hmm" } : finish);
    expect((await run(createScriptedModel("t", policy))).stopReason).toBe("finished");
  });

  it("stops with the provider error on an HTTP failure", async () => {
    const model = createScriptedModel("t", () => {
      throw new ModelHttpError("Anthropic", 529, "overloaded");
    });
    const result = await run(model);
    expect(result).toMatchObject({ stopReason: "model_error", turns: 0 });
    expect(result.error).toContain("529");
  });

  it("rethrows bugs that are not provider errors", async () => {
    const model = createScriptedModel("t", () => {
      throw new TypeError("bug");
    });
    await expect(run(model)).rejects.toThrow("bug");
  });

  it("reports every model call, priced by the model that answered, and stops if the hook throws", async () => {
    const records: unknown[] = [];
    const policy: ScriptedPolicy = (_r, turn) =>
      turn === 0 ? { toolCalls: [{ name: "a", input: {} }] } : finish;
    const result = await runAgentLoop({
      model: createScriptedModel("t", policy, { pricedAs: "anthropic:claude-haiku-5-5" }),
      system: "s",
      prompt: "p",
      tools: [],
      execute: echo,
      onTurn: async (r) => {
        records.push(r);
      },
    });
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ turn: 1, model: "anthropic:claude-haiku-5-5" });
    const total = (records as { costUsd: number }[]).reduce((sum, r) => sum + r.costUsd, 0);
    expect(total).toBeGreaterThan(0);
    expect(result.costUsd).toBeCloseTo(total, 12);

    const stopped = runAgentLoop({
      model: createScriptedModel("t", policy),
      system: "s",
      prompt: "p",
      tools: [],
      execute: echo,
      onTurn: async () => {
        throw new Error("lease gone");
      },
    });
    await expect(stopped).rejects.toThrow("lease gone");
  });
});
