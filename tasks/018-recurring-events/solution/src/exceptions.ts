export interface Exceptions {
  /** Occurrences that will not happen. */
  readonly cancelled?: readonly string[];
  /** Occurrences moved to another day. */
  readonly moved?: readonly { readonly from: string; readonly to: string }[];
}

/** A series' dates after cancellations and moves, in date order. */
export function applyExceptions(dates: readonly string[], exceptions: Exceptions = {}): string[] {
  const cancelled = new Set(exceptions.cancelled ?? []);
  const moves = new Map((exceptions.moved ?? []).map((move) => [move.from, move.to]));
  return dates
    .filter((date) => !cancelled.has(date))
    .map((date) => moves.get(date) ?? date)
    .sort();
}
