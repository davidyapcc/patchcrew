export type QueryInput = Record<string, string | number | readonly (string | number)[] | undefined>;

/** Turns an object into "a=1&b=2". */
export function stringifyQuery(query: QueryInput): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`);
    }
  }
  return parts.join("&");
}
