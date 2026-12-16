import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeRanges } from "../src/merge.ts";
import { overlaps } from "../src/overlap.ts";

test("ranges that share time overlap", () => {
  assert.equal(overlaps({ start: 600, end: 660 }, { start: 630, end: 690 }), true);
});

test("merges sorted overlapping ranges", () => {
  assert.deepEqual(
    mergeRanges([
      { start: 1, end: 3 },
      { start: 2, end: 4 },
    ]),
    [{ start: 1, end: 4 }],
  );
});
