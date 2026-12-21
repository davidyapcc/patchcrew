export type Query = Record<string, string | string[]>;

/** Parses "a=1&b=2" (with or without a leading "?") into an object. */
export function parseQuery(text: string): Query {
  const query: Query = {};
  for (const part of text.replace(/^\?/, "").split("&")) {
    if (part === "") continue;
    const eq = part.indexOf("=");
    const key = decode(eq === -1 ? part : part.slice(0, eq));
    const value = eq === -1 ? "" : decode(part.slice(eq + 1));
    const existing = query[key];
    if (existing === undefined) query[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else query[key] = [existing, value];
  }
  return query;
}

function decode(text: string): string {
  return decodeURIComponent(text.replaceAll("+", " "));
}
