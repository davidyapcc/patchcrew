import type { Graph } from "./manifest.ts";

export class CycleError extends Error {
  readonly path: readonly string[];
  constructor(path: readonly string[]) {
    super(`Dependency cycle: ${path.join(" -> ")}`);
    this.name = "CycleError";
    this.path = path;
  }
}

/** A dependency cycle as a path that starts and ends on the same package, or undefined. */
export function findCycle(graph: Graph): string[] | undefined {
  const done = new Set<string>();
  const stack: string[] = [];
  const visit = (name: string): string[] | undefined => {
    if (done.has(name)) return undefined;
    const at = stack.indexOf(name);
    if (at !== -1) return [...stack.slice(at), name];
    stack.push(name);
    for (const dep of graph.get(name) ?? []) {
      if (dep === name) continue;
      const cycle = visit(dep);
      if (cycle) return cycle;
    }
    stack.pop();
    done.add(name);
    return undefined;
  };
  for (const name of graph.keys()) {
    const cycle = visit(name);
    if (cycle) return cycle;
  }
  return undefined;
}
