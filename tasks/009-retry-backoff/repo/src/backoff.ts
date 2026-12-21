export interface BackoffOptions {
  readonly baseMs: number;
  readonly maxMs: number;
  /** Growth per attempt; 2 doubles the delay each time. */
  readonly factor?: number;
}

/** Delay before retry number `attempt` (1 for the first retry), without jitter. */
export function backoffDelay(attempt: number, options: BackoffOptions): number {
  const factor = options.factor ?? 2;
  return Math.min(options.maxMs, options.baseMs * factor ** attempt);
}

/** A delay between half of backoffDelay and backoffDelay. `random` returns a number in [0, 1). */
export function jitteredDelay(
  attempt: number,
  options: BackoffOptions,
  random: () => number = Math.random,
): number {
  const delay = backoffDelay(attempt, options);
  return delay / 2 + random() * delay;
}
