// Model calls fail: rate limits, overloads, dropped connections, an exhausted key. This wraps a model
// so transient errors are retried with exponential backoff and jitter, and when the primary keeps
// failing (or rejects the key) the call moves to a fallback model for the rest of the conversation.
// Request bugs (400, 404, 413) are never retried: they would fail the same way again.
import { spanEvent } from "../telemetry/tracing.ts";
import { type ChatModel, ModelHttpError, type ModelRequest, type ModelTurn } from "./types.ts";

export interface RetryPolicy {
  /** Retries after the first failure, per model. */
  readonly retries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { retries: 3, baseDelayMs: 1_000, maxDelayMs: 20_000 };

export type ModelEvent =
  | {
      readonly kind: "model_retry";
      readonly model: string;
      readonly status: number;
      readonly retry: number;
      readonly delayMs: number;
    }
  | {
      readonly kind: "model_fallback";
      readonly from: string;
      readonly to: string;
      readonly status: number;
    };

export interface ResilientModelOptions {
  readonly primary: ChatModel;
  readonly fallback?: ChatModel;
  readonly retry?: RetryPolicy;
  readonly onEvent?: (event: ModelEvent) => void | Promise<void>;
  /** Injected in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

/** Worth retrying on the same model: no response, timeout, conflict, rate limit, server errors. */
export function isRetryable(status: number): boolean {
  return status === 0 || status === 408 || status === 409 || status === 429 || status >= 500;
}

/** Worth moving to another model: anything retryable, plus a rejected or exhausted key. */
export function isFallbackable(status: number): boolean {
  return isRetryable(status) || status === 401 || status === 403;
}

/** Full jitter: a random delay up to the exponential cap, so parallel workers spread out. */
export function backoffMs(policy: RetryPolicy, retry: number, random: () => number): number {
  const cap = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (retry - 1));
  return Math.round(random() * cap);
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createResilientModel(options: ResilientModelOptions): ChatModel {
  const policy = options.retry ?? DEFAULT_RETRY;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  // Once a conversation moves to the fallback it stays there: switching back and forth would mix
  // two models' turns for no gain, and the primary was failing.
  let current = options.primary;

  return {
    id: options.primary.id,
    async complete(request: ModelRequest): Promise<ModelTurn> {
      let retry = 0;
      for (;;) {
        try {
          const turn = await current.complete(request);
          return { ...turn, model: turn.model ?? current.id };
        } catch (error) {
          if (!(error instanceof ModelHttpError)) throw error;
          if (isRetryable(error.status) && retry < policy.retries) {
            retry++;
            const delayMs = backoffMs(policy, retry, random);
            spanEvent("model_retry", { model: current.id, status: error.status, retry, delayMs });
            await options.onEvent?.({
              kind: "model_retry",
              model: current.id,
              status: error.status,
              retry,
              delayMs,
            });
            await sleep(delayMs);
            continue;
          }
          const fallback = options.fallback;
          if (fallback && current !== fallback && isFallbackable(error.status)) {
            spanEvent("model_fallback", {
              from: current.id,
              to: fallback.id,
              status: error.status,
            });
            await options.onEvent?.({
              kind: "model_fallback",
              from: current.id,
              to: fallback.id,
              status: error.status,
            });
            current = fallback;
            retry = 0;
            continue;
          }
          throw error;
        }
      }
    },
  };
}
