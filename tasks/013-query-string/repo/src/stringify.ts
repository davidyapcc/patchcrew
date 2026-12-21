export type QueryInput = Record<string, string | number | readonly (string | number)[] | undefined>;

/** Turns an object into "a=1&b=2". */
export function stringifyQuery(query: QueryInput): string {
  return Object.entries(query)
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
}
