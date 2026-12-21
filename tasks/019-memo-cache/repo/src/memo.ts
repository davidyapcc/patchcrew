import type { Clock } from "./clock.ts";
import { cacheKey } from "./keys.ts";
import { TtlCache } from "./ttl-cache.ts";

export interface MemoOptions {
  readonly ttlMs: number;
  readonly clock?: Clock;
}

/**
 * Wraps an async function so calls with the same arguments within `ttlMs` share one result.
 * Calls made while the first is pending share its promise.
 */
export function memoize<A extends unknown[], R>(
  fn: (...args: A) => Promise<R>,
  options: MemoOptions,
): (...args: A) => Promise<R> {
  const cache = new TtlCache<Promise<R>>(options.ttlMs, options.clock);
  return (...args: A) => {
    const key = cacheKey(args);
    const hit = cache.get(key);
    if (hit) return hit;
    const pending = fn(...args);
    cache.set(key, pending);
    return pending;
  };
}
