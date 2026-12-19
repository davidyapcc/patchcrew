import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { createAnthropicModel } from "../src/models/anthropic.ts";
import { createOllamaModel, stripReasoning, toChatMessages } from "../src/models/ollama.ts";
import { costUsd, priceFor } from "../src/models/pricing.ts";
import { createScriptedModel } from "../src/models/scripted.ts";
import { addUsage, ModelHttpError, ZERO_USAGE } from "../src/models/types.ts";

const request = {
  system: "sys",
  tools: [
    {
      name: "read_file",
      description: "Read",
      input_schema: { type: "object" as const, properties: { path: { type: "string" } } },
    },
  ],
  messages: [{ role: "user" as const, content: "fix it" }],
  maxTokens: 1000,
};

function anthropicMessage(overrides: Partial<Anthropic.Message> = {}): Anthropic.Message {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: "Reading.", citations: null },
      { type: "tool_use", id: "tu_1", name: "read_file", input: { path: "src/a.ts" } },
    ],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_read_input_tokens: 50,
      cache_creation_input_tokens: 10,
    },
    ...overrides,
  } as Anthropic.Message;
}

describe("Anthropic adapter", () => {
  it("sends effort and caching, keeps thinking blocks, and maps the reply", async () => {
    const create = vi.fn(async () => anthropicMessage());
    const model = createAnthropicModel({ effort: "low", client: { messages: { create } } });
    const turn = await model.complete(request);
    expect(model.id).toBe("anthropic:claude-haiku-5-5");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "claude-haiku-5-5",
        max_tokens: 1000,
        system: "sys",
        output_config: { effort: "low" },
        cache_control: { type: "ephemeral" },
      }),
    );
    expect(turn.text).toBe("Reading.");
    expect(turn.toolCalls).toEqual([
      { id: "tu_1", name: "read_file", input: { path: "src/a.ts" } },
    ]);
    expect(turn.stopReason).toBe("tool_use");
    expect(turn.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 50,
      cacheWriteTokens: 10,
    });
    expect((turn.message.content as unknown[])[0]).toMatchObject({ type: "thinking" });
  });

  it.each([
    ["end_turn", "end_turn"],
    ["max_tokens", "max_tokens"],
    ["refusal", "refusal"],
    ["pause_turn", "other"],
  ] as const)("maps stop reason %s", async (reason, expected) => {
    const create = vi.fn(async () => anthropicMessage({ stop_reason: reason }));
    const turn = await createAnthropicModel({ client: { messages: { create } } }).complete(request);
    expect(turn.stopReason).toBe(expected);
  });

  it("defaults missing cache counts to zero", async () => {
    const usage = { input_tokens: 1, output_tokens: 1 } as Anthropic.Usage;
    const create = vi.fn(async () => anthropicMessage({ usage }));
    const turn = await createAnthropicModel({ client: { messages: { create } } }).complete(request);
    expect(turn.usage.cacheReadTokens).toBe(0);
    expect(turn.usage.cacheWriteTokens).toBe(0);
  });

  it("wraps SDK HTTP errors with their status and rethrows others", async () => {
    const apiError = Object.assign(Object.create(Anthropic.APIError.prototype), {
      status: 429,
      message: "rate limited",
    });
    const failing = createAnthropicModel({
      client: { messages: { create: vi.fn(async () => Promise.reject(apiError)) } },
    });
    await expect(failing.complete(request)).rejects.toMatchObject({
      name: "ModelHttpError",
      status: 429,
    });
    const broken = createAnthropicModel({
      client: { messages: { create: vi.fn(async () => Promise.reject(new TypeError("boom"))) } },
    });
    await expect(broken.complete(request)).rejects.toThrow("boom");
  });

  it("reports a connection error as status 0, so it can be retried", async () => {
    const offline = createAnthropicModel({
      client: {
        messages: {
          create: vi.fn(async () =>
            Promise.reject(new Anthropic.APIConnectionError({ message: "connection reset" })),
          ),
        },
      },
    });
    await expect(offline.complete(request)).rejects.toMatchObject({
      name: "ModelHttpError",
      status: 0,
    });
  });

  it("builds a real SDK client when none is given", () => {
    expect(createAnthropicModel({ model: "claude-sonnet-5-5" }).id).toBe(
      "anthropic:claude-sonnet-5-5",
    );
  });
});

describe("Ollama adapter", () => {
  const okResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  it("posts Chat Completions with tools and maps tool calls and usage", async () => {
    const fetchFn = vi.fn(async () =>
      okResponse({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              content: "<think>hmm</think>Reading.",
              tool_calls: [
                { id: "t1", function: { name: "read_file", arguments: '{"path":"src/a.ts"}' } },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 30, completion_tokens: 5 },
      }),
    );
    const model = createOllamaModel({
      model: "qwen3:8b",
      baseUrl: "http://box:11434/v1/",
      fetchFn,
    });
    const turn = await model.complete(request);
    expect(model.id).toBe("ollama:qwen3:8b");
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://box:11434/v1/chat/completions");
    const body = JSON.parse(String(init.body));
    expect(body.tools[0]).toEqual({
      type: "function",
      function: {
        name: "read_file",
        description: "Read",
        parameters: request.tools[0]?.input_schema,
      },
    });
    expect(turn.text).toBe("Reading.");
    expect(turn.toolCalls).toEqual([{ id: "t1", name: "read_file", input: { path: "src/a.ts" } }]);
    expect(turn.stopReason).toBe("tool_use");
    expect(turn.usage.inputTokens).toBe(30);
    expect(turn.message.content).toEqual([
      { type: "text", text: "Reading." },
      { type: "tool_use", id: "t1", name: "read_file", input: { path: "src/a.ts" } },
    ]);
  });

  it.each([
    ["stop", "end_turn"],
    ["length", "max_tokens"],
    [null, "other"],
  ] as const)("maps finish reason %s", async (reason, expected) => {
    const fetchFn = vi.fn(async () =>
      okResponse({ choices: [{ finish_reason: reason, message: { content: "ok" } }] }),
    );
    const turn = await createOllamaModel({ fetchFn }).complete({ ...request, tools: [] });
    expect(turn.stopReason).toBe(expected);
    expect(turn.usage.inputTokens).toBe(0);
  });

  it("keeps bad tool-call JSON for the tool layer to reject", async () => {
    const fetchFn = vi.fn(async () =>
      okResponse({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { id: "a", function: { name: "x", arguments: "{oops" } },
                { id: "b", function: { name: "list_files", arguments: "" } },
              ],
            },
          },
        ],
      }),
    );
    const turn = await createOllamaModel({ fetchFn }).complete(request);
    expect(turn.toolCalls.map((c) => c.input)).toEqual([{ __invalid_json: "{oops" }, {}]);
  });

  it("reports an unreachable server as status 0, so it can be retried", async () => {
    const fetchFn = vi.fn(async () => Promise.reject(new TypeError("fetch failed")));
    await expect(createOllamaModel({ fetchFn }).complete(request)).rejects.toMatchObject({
      name: "ModelHttpError",
      status: 0,
    });
  });

  it("throws ModelHttpError on a non-2xx reply", async () => {
    const fetchFn = vi.fn(async () => new Response("model not found", { status: 404 }));
    await expect(createOllamaModel({ fetchFn }).complete(request)).rejects.toBeInstanceOf(
      ModelHttpError,
    );
  });

  it("converts Anthropic-shaped history to Chat Completions messages", () => {
    const messages = toChatMessages("sys", [
      { role: "user", content: "fix it" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "", signature: "s" },
          { type: "text", text: "Reading." },
          { type: "tool_use", id: "t1", name: "read_file", input: { path: "a" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: "file body" },
          {
            type: "tool_result",
            tool_use_id: "t2",
            content: [{ type: "text", text: "array body" }],
          },
          { type: "tool_result", tool_use_id: "t3" },
          { type: "text", text: "Keep going." },
        ],
      },
      { role: "assistant", content: "plain answer" },
      { role: "assistant", content: [{ type: "text", text: "no tools" }] },
    ]);
    expect(messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "fix it" },
      {
        role: "assistant",
        content: "Reading.",
        tool_calls: [
          {
            id: "t1",
            type: "function",
            function: { name: "read_file", arguments: '{"path":"a"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "t1", content: "file body" },
      { role: "tool", tool_call_id: "t2", content: "array body" },
      { role: "tool", tool_call_id: "t3", content: "" },
      { role: "user", content: "Keep going." },
      { role: "assistant", content: "plain answer" },
      { role: "assistant", content: "no tools" },
    ]);
  });

  it("sends a null content for a tool-only assistant turn", () => {
    const [, assistant] = toChatMessages("s", [
      { role: "assistant", content: [{ type: "tool_use", id: "t", name: "n", input: {} }] },
    ]);
    expect(assistant).toMatchObject({ role: "assistant", content: null });
  });

  it("strips reasoning tags", () => {
    expect(stripReasoning("<think>a\nb</think>\nAnswer")).toBe("Answer");
  });
});

describe("pricing", () => {
  it("prices Claude Haiku 5.5 with cache multipliers", () => {
    const usage = {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 1_000_000,
    };
    // 0.10 input + 0.50 output + 0.01 cache read + 0.125 cache write
    expect(costUsd("anthropic:claude-haiku-5-5", usage)).toBeCloseTo(0.735);
  });

  it("treats local and scripted models as free and refuses unknown hosted ones", () => {
    expect(priceFor("ollama:qwen3:8b").inputPerMTok).toBe(0);
    expect(priceFor("scripted:oracle").outputPerMTok).toBe(0);
    expect(() => priceFor("anthropic:claude-unknown")).toThrow("No price");
  });

  it("adds usage", () => {
    const one = { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 };
    expect(addUsage(addUsage(ZERO_USAGE, one), one)).toEqual({
      inputTokens: 2,
      outputTokens: 4,
      cacheReadTokens: 6,
      cacheWriteTokens: 8,
    });
  });
});

describe("scripted model", () => {
  it("gives each tool call a unique id and estimates tokens", async () => {
    const model = createScriptedModel("x", () => ({
      text: "hi",
      toolCalls: [{ name: "a", input: {} }],
    }));
    const first = await model.complete(request);
    const second = await model.complete(request);
    expect(first.toolCalls[0]?.id).not.toBe(second.toolCalls[0]?.id);
    expect(first.usage.inputTokens).toBeGreaterThan(0);
    expect(first.message.content).toEqual([
      { type: "text", text: "hi" },
      { type: "tool_use", id: "call_1", name: "a", input: {} },
    ]);
  });
});
