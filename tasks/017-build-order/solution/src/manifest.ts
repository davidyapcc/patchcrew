/** Package name to the names it depends on, in manifest order. */
export type Graph = ReadonlyMap<string, readonly string[]>;

/**
 * Reads a manifest: one package per line as `name: dep, dep`. Blank lines and lines starting with
 * `#` are skipped.
 */
export function parseManifest(text: string): Graph {
  const graph = new Map<string, string[]>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon === -1) throw new Error(`Expected "name: deps" but got: ${line}`);
    const name = line.slice(0, colon).trim();
    const deps = line
      .slice(colon + 1)
      .split(",")
      .map((dep) => dep.trim())
      .filter((dep) => dep !== "");
    graph.set(name, deps);
  }
  return graph;
}
