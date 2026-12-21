import { applyExceptions, type Exceptions } from "./exceptions.ts";
import { expandWeekly, type WeeklyRule } from "./recurrence.ts";

export interface Series {
  readonly title: string;
  readonly rule: WeeklyRule;
  readonly exceptions?: Exceptions;
}

/** A series' occurrences from `from` to `to`, both inclusive, in date order. */
export function occurrences(series: Series, from: string, to: string): string[] {
  return applyExceptions(expandWeekly(series.rule), series.exceptions).filter(
    (date) => date >= from && date <= to,
  );
}

/** Every occurrence of several series in a range, as "date title", in date order. */
export function agenda(series: readonly Series[], from: string, to: string): string[] {
  return series
    .flatMap((s) => occurrences(s, from, to).map((date) => `${date} ${s.title}`))
    .sort();
}
