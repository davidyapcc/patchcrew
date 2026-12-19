import { describe, expect, it, vi } from "vitest";
import {
  backoffMs,
  createResilientModel,
  DEFAULT_RETRY,
  isFallbackable,
  isRetryable,
  type ModelEvent,
} from "../src/models/resilient.ts";
import { createScriptedModel } from "../src/models/scripted.ts";
import { type ChatModel, ModelHttpError, type ModelRequest } from "../src/models/types.ts";

const request: ModelRequest = {
  system: "s",
  tools: [],
  messages: [{ role: "user", content: "hi" }],
  maxTokens: 100,
};

/** Fails with each status in turn, then answers. */
function flaky(id: string, statuses: number[]): ChatModel & { calls: number } {
  const ok = createScriptedModel(id, () => ({ text: `from ${id}` }));
  const model = {
    id,
    calls: 0,
    async complete(r: ModelRequest) {
      const status = statuses[model.calls++];
      if (status !== undefined) throw new ModelHttpError("Test", status, "nope");
      return ok.complete(r);
    },
  };
  return model;
}

function harness(primary: ChatModel, fallback?: ChatModel, retries = 2) {
  const events: ModelEvent[] = [];
  const sleep = vi.fn(async () => {});
  const model = createResilientModel({
    primary,
    ...(fallback ? { fallback } : {}),
    retry: { retries, baseDelayMs: 100, maxDelayMs: 1_000 },
    onEvent: (e) => {
      events.push(e);
    },
    sleep,
    random: () => 1,
  });
  return { model, events, sleep };
}

describe("resilient model", () => {
  it("classifies statuses: outages retry, a refused key falls back, request bugs do neither", () => {
    for (const s of [0, 408, 409, 429, 500, 529]) expect(isRetryable(s)).toBe(true);
    for (const s of [400, 401, 403, 404, 413]) expect(isRetryable(s)).toBe(false);
    expect(isFallbackable(401)).toBe(true);
    expect(isFallbackable(403)).toBe(true);
    expect(isFallbackable(400)).toBe(false);
  });

  it("backs off exponentially with full jitter, capped", () => {
    expect([1, 2, 3, 4, 5, 6].map((n) => backoffMs(DEFAULT_RETRY, n, () => 1))).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 20_000,
    ]);
    expect(backoffMs(DEFAULT_RETRY, 3, () => 0.5)).toBe(2_000);
    expect(backoffMs(DEFAULT_RETRY, 3, () => 0)).toBe(0);
  });

  it("retries transient errors and returns the answer, logging each retry", async () => {
    const primary = flaky("p", [529, 0]);
    const { model, events, sleep } = harness(primary);
    const turn = await model.complete(request);
    expect(turn.text).toBe("from p");
    expect(turn.model).toBe("p");
    expect(primary.calls).toBe(3);
    expect(sleep.mock.calls).toEqual([[100], [200]]);
    expect(events).toEqual([
      { kind: "model_retry", model: "p", status: 529, retry: 1, delayMs: 100 },
      { kind: "model_retry", model: "p", status: 0, retry: 2, delayMs: 200 },
    ]);
  });

  it("gives up after its retries when there is no fallback", async () => {
    const primary = flaky("p", [500, 500, 500, 500]);
    const { model } = harness(primary);
    await expect(model.complete(request)).rejects.toMatchObject({ status: 500 });
    expect(primary.calls).toBe(3);
  });

  it("never retries a request bug", async () => {
    const primary = flaky("p", [400]);
    const fallback = flaky("f", []);
    const { model, sleep } = harness(primary, fallback);
    await expect(model.complete(request)).rejects.toMatchObject({ status: 400 });
    expect(primary.calls).toBe(1);
    expect(fallback.calls).toBe(0);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("falls back once retries run out, and stays on the fallback", async () => {
    const primary = flaky("p", [503, 503, 503, 503, 503]);
    const fallback = flaky("f", []);
    const { model, events } = harness(primary, fallback);
    const first = await model.complete(request);
    expect(first).toMatchObject({ text: "from f", model: "f" });
    expect(events.at(-1)).toEqual({ kind: "model_fallback", from: "p", to: "f", status: 503 });
    await model.complete(request);
    expect(primary.calls).toBe(3);
    expect(fallback.calls).toBe(2);
    // The wrapper keeps the primary's id; each turn says which model answered (and is priced).
    expect(model.id).toBe("p");
  });

  it("falls back at once when the key is refused", async () => {
    const primary = flaky("p", [403]);
    const fallback = flaky("f", []);
    const { model, sleep } = harness(primary, fallback);
    expect((await model.complete(request)).model).toBe("f");
    expect(primary.calls).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries the fallback too, then gives up", async () => {
    const primary = flaky("p", [401]);
    const fallback = flaky("f", [429, 429, 429]);
    const { model } = harness(primary, fallback);
    await expect(model.complete(request)).rejects.toMatchObject({ status: 429 });
    expect(fallback.calls).toBe(3);
  });

  it("rethrows errors that are not provider errors", async () => {
    const broken: ChatModel = {
      id: "b",
      complete: async () => {
        throw new TypeError("bug");
      },
    };
    const { model } = harness(broken, flaky("f", []));
    await expect(model.complete(request)).rejects.toThrow("bug");
  });

  it("sleeps for real by default", async () => {
    const model = createResilientModel({
      primary: flaky("p", [500]),
      retry: { retries: 1, baseDelayMs: 1, maxDelayMs: 1 },
    });
    expect((await model.complete(request)).text).toBe("from p");
  });
});
