import type { Entry } from "./parse.ts";

/** Number of lines per minute, keyed by minute and in time order. */
export function perMinute(entries: readonly Entry[]): Map<string, number> {
  const counts = new Map<string, number>();
  const sorted = [...entries].sort((a, b) => a.time.getTime() - b.time.getTime());
  for (const entry of sorted) {
    const key = entry.time.toISOString().slice(0, 16);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
