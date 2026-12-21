/** Calendar dates as ISO strings (YYYY-MM-DD), computed in UTC so they never shift by a day. */

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** The Sunday on or before a date. */
export function startOfWeek(date: string): string {
  return addDays(date, -weekday(date));
}
