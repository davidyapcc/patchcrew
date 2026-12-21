import assert from "node:assert/strict";
import { test } from "node:test";
import { CycleError } from "../src/cycles.ts";
import { buildOrder, UnknownPackageError } from "../src/graph.ts";

test("a single package with no dependencies", () => {
  assert.deepEqual(buildOrder(new Map([["core", []]])), ["core"]);
});

test("an unknown dependency is an error", () => {
  assert.throws(() => buildOrder(new Map([["app", ["nope"]]])), UnknownPackageError);
});

test("a two-package cycle is an error", () => {
  const graph = new Map([
    ["a", ["b"]],
    ["b", ["a"]],
  ]);
  assert.throws(() => buildOrder(graph), CycleError);
});
