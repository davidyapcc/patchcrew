// USD per million tokens, for the run budget and the cost column of the benchmark. Local models
// cost nothing per call. Cache writes bill at 1.25x input and cache reads at 0.1x input.
import type { Usage } from "./types.ts";

export interface Price {
  readonly inputPerMTok: number;
  readonly outputPerMTok: number;
}

/** Anthropic list prices (prompts up to 100K tokens for Haiku 5.5), checked 2026-12-16. */
export const PRICES: Readonly<Record<string, Price>> = {
  "anthropic:claude-haiku-5-5": { inputPerMTok: 0.1, outputPerMTok: 0.5 },
  "anthropic:claude-sonnet-5-5": { inputPerMTok: 2, outputPerMTok: 10 },
  "anthropic:claude-opus-5-5": { inputPerMTok: 4, outputPerMTok: 20 },
};

const FREE: Price = { inputPerMTok: 0, outputPerMTok: 0 };

/** Price for a model id; local and scripted models are free, unknown hosted models throw. */
export function priceFor(modelId: string): Price {
  const known = PRICES[modelId];
  if (known) return known;
  if (modelId.startsWith("ollama:") || modelId.startsWith("scripted:")) return FREE;
  throw new Error(`No price for ${modelId}; add it to PRICES so the budget can be enforced.`);
}

export function costUsd(modelId: string, usage: Usage): number {
  const price = priceFor(modelId);
  const input = usage.inputTokens + usage.cacheWriteTokens * 1.25 + usage.cacheReadTokens * 0.1;
  return (input * price.inputPerMTok + usage.outputTokens * price.outputPerMTok) / 1_000_000;
}
