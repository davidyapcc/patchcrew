import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsvLine } from "../src/csv.ts";

test("keeps commas inside quoted fields", () => {
  assert.deepEqual(parseCsvLine('Tan,"Kuala Lumpur, MY",3'), ["Tan", "Kuala Lumpur, MY", "3"]);
});

test("unescapes doubled quotes", () => {
  assert.deepEqual(parseCsvLine('"say ""hi""",x'), ['say "hi"', "x"]);
});

test("keeps empty fields, including a trailing one", () => {
  assert.deepEqual(parseCsvLine("a,,c,"), ["a", "", "c", ""]);
});

test("an empty quoted field is an empty string", () => {
  assert.deepEqual(parseCsvLine('"",b'), ["", "b"]);
});

test("a single field with no commas", () => {
  assert.deepEqual(parseCsvLine("solo"), ["solo"]);
});
