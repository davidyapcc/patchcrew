import type { Clock } from "./clock.ts";
import { memoize } from "./memo.ts";

export interface Price {
  readonly productId: string;
  readonly currency: string;
  readonly cents: number;
}

export type FetchPrice = (productId: string, currency: string) => Promise<Price>;

/** A price lookup that caches each product and currency for a minute. */
export function createClient(fetchPrice: FetchPrice, clock?: Clock) {
  return {
    getProduct: memoize(fetchPrice, { ttlMs: 60_000, clock }),
  };
}
