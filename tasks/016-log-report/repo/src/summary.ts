import type { Entry } from "./parse.ts";

/** Number of lines per minute, keyed by minute and in time order. */
export function perMinute(entries: readonly Entry[]): Map<string, number> {
  const counts = new Map<string, number>();
  const sorted = [...entries].sort((a, b) => a.time.getTime() - b.time.getTime());
  for (const entry of sorted) {
    const key = `${pad(entry.time.getUTCHours())}:${pad(entry.time.getUTCMinutes())}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}
