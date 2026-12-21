/** A cache key for a call's arguments. Arguments are strings, numbers, booleans or plain data. */
export function cacheKey(args: readonly unknown[]): string {
  return JSON.stringify(args[0]);
}
