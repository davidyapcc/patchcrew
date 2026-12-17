import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsvLine } from "../src/csv.ts";

test("splits plain fields", () => {
  assert.deepEqual(parseCsvLine("a,b,c"), ["a", "b", "c"]);
});
