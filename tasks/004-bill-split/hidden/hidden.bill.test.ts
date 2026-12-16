import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAmount } from "../src/parse.ts";
import { splitEvenly } from "../src/split.ts";

test("parses cents exactly", () => {
  assert.equal(parseAmount("19.99"), 1999);
  assert.equal(parseAmount("0.29"), 29);
  assert.equal(parseAmount("4.35"), 435);
  assert.equal(parseAmount("1.1"), 110);
});

test("gives leftover cents to the first people", () => {
  assert.deepEqual(splitEvenly(1999, 3), [667, 666, 666]);
  assert.deepEqual(splitEvenly(1001, 4), [251, 250, 250, 250]);
});

test("parts always add up to the total", () => {
  for (const total of [0, 1, 7, 1999, 12345]) {
    for (const people of [1, 2, 3, 7]) {
      const parts = splitEvenly(total, people);
      assert.equal(parts.length, people);
      assert.equal(
        parts.reduce((sum, part) => sum + part, 0),
        total,
      );
      assert.ok(Math.max(...parts) - Math.min(...parts) <= 1);
    }
  }
});

test("still rejects zero people", () => {
  assert.throws(() => splitEvenly(100, 0), RangeError);
});
