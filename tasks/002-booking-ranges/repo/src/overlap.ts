/** A half-open time range [start, end), in minutes since midnight. */
export interface Range {
  start: number;
  end: number;
}

/** Whether two bookings use any of the same time. */
export function overlaps(a: Range, b: Range): boolean {
  return a.start <= b.end && b.start <= a.end;
}
