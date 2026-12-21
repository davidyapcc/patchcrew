import { atLeast, type Level } from "./levels.ts";
import type { Entry } from "./parse.ts";

export interface FilterOptions {
  /** Keep lines at this level or more severe. */
  readonly minLevel?: Level;
  /** Keep lines logged at or after this time. */
  readonly since?: Date;
}

export function filterEntries(entries: readonly Entry[], options: FilterOptions = {}): Entry[] {
  return entries.filter((entry) => {
    if (options.minLevel && !atLeast(entry.level, options.minLevel)) return false;
    if (options.since && !(entry.time.getTime() > options.since.getTime())) return false;
    return true;
  });
}
