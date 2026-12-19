export type Query = Record<string, string | string[]>;

/** Parses "a=1&b=2" (with or without a leading "?") into an object. */
export function parseQuery(text: string): Query {
  const query: Query = {};
  for (const part of text.replace(/^\?/, "").split("&")) {
    if (part === "") continue;
    const [key, value] = part.split("=");
    query[decodeURIComponent(key as string)] = decodeURIComponent(value ?? "");
  }
  return query;
}
