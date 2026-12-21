import { type FilterOptions, filterEntries } from "./filter.ts";
import { type Entry, parseLog } from "./parse.ts";
import { perMinute } from "./summary.ts";

export interface Report {
  readonly entries: readonly Entry[];
  readonly perMinute: ReadonlyMap<string, number>;
}

/** Parses a log, keeps the lines the options ask for and counts them per minute. */
export function buildReport(text: string, options: FilterOptions = {}): Report {
  const entries = filterEntries(parseLog(text), options);
  return { entries, perMinute: perMinute(entries) };
}
