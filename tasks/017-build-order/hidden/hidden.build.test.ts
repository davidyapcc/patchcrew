import assert from "node:assert/strict";
import { test } from "node:test";
import { plan } from "../src/cli.ts";
import { CycleError } from "../src/cycles.ts";
import { buildOrder } from "../src/graph.ts";
import { parseManifest } from "../src/manifest.ts";

test("dependencies build first", () => {
  assert.deepEqual(buildOrder(parseManifest("app: core\ncore:")), ["core", "app"]);
});

test("independent packages keep manifest order", () => {
  const manifest = ["# packages", "web: ui, api", "api: core", "ui: core", "core:", "docs:"].join(
    "\n",
  );
  assert.deepEqual(buildOrder(parseManifest(manifest)), ["core", "ui", "api", "web", "docs"]);
});

test("reads spaces after commas and empty dependency lists", () => {
  const graph = parseManifest("app: core, utils\ncore:\nutils:  ");
  assert.deepEqual([...graph], [
    ["app", ["core", "utils"]],
    ["core", []],
    ["utils", []],
  ]);
  assert.equal(plan("app: core, utils\ncore:\nutils:"), "1. core\n2. utils\n3. app");
});

test("a package that depends on itself is a cycle", () => {
  assert.throws(
    () => buildOrder(parseManifest("core: core")),
    (error: unknown) => error instanceof CycleError && error.path.join(",") === "core,core",
  );
});
