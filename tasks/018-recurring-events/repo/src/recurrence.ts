import { addDays, startOfWeek } from "./dates.ts";

export interface WeeklyRule {
  /** First day of the series. No occurrence falls before it. */
  readonly start: string;
  /** Weekdays the series repeats on, 0 = Sunday ... 6 = Saturday. */
  readonly weekdays: readonly number[];
  /** Last day of the series, inclusive. */
  readonly until: string;
}

/** Every date of a weekly series, in order. */
export function expandWeekly(rule: WeeklyRule): string[] {
  const days = [...new Set(rule.weekdays)].sort((a, b) => a - b);
  const dates: string[] = [];
  for (let week = addDays(startOfWeek(rule.start), 7); week <= rule.until; week = addDays(week, 7)) {
    for (const day of days) {
      const date = addDays(week, day);
      if (date >= rule.start && date < rule.until) dates.push(date);
    }
  }
  return dates;
}
