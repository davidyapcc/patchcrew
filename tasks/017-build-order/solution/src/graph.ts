import { CycleError, findCycle } from "./cycles.ts";
import type { Graph } from "./manifest.ts";

export class UnknownPackageError extends Error {
  constructor(name: string, from: string) {
    super(`${from} depends on unknown package "${name}"`);
    this.name = "UnknownPackageError";
  }
}

/** Every package once, each after all of its dependencies. */
export function buildOrder(graph: Graph): string[] {
  for (const [name, deps] of graph) {
    for (const dep of deps) {
      if (!graph.has(dep)) throw new UnknownPackageError(dep, name);
    }
  }
  const cycle = findCycle(graph);
  if (cycle) throw new CycleError(cycle);

  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const dep of graph.get(name) ?? []) visit(dep);
    order.push(name);
  };
  for (const name of graph.keys()) visit(name);
  return order;
}
