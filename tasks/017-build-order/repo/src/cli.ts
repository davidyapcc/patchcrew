import { buildOrder } from "./graph.ts";
import { parseManifest } from "./manifest.ts";

/** The build plan for a manifest, as numbered lines. */
export function plan(manifest: string): string {
  return buildOrder(parseManifest(manifest))
    .map((name, i) => `${i + 1}. ${name}`)
    .join("\n");
}
