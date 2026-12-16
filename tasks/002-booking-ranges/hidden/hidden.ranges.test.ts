import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeRanges } from "../src/merge.ts";
import { overlaps } from "../src/overlap.ts";

test("back-to-back bookings do not overlap", () => {
  assert.equal(overlaps({ start: 600, end: 660 }, { start: 660, end: 720 }), false);
  assert.equal(overlaps({ start: 660, end: 720 }, { start: 600, end: 660 }), false);
});

test("a range inside another overlaps", () => {
  assert.equal(overlaps({ start: 600, end: 720 }, { start: 630, end: 640 }), true);
});

test("merges unsorted input", () => {
  assert.deepEqual(
    mergeRanges([
      { start: 5, end: 7 },
      { start: 1, end: 3 },
      { start: 2, end: 4 },
    ]),
    [
      { start: 1, end: 4 },
      { start: 5, end: 7 },
    ],
  );
});

test("touching ranges merge into one block", () => {
  assert.deepEqual(
    mergeRanges([
      { start: 3, end: 5 },
      { start: 1, end: 3 },
    ]),
    [{ start: 1, end: 5 }],
  );
});

test("does not change the caller's array or ranges", () => {
  const input = [
    { start: 5, end: 7 },
    { start: 1, end: 6 },
  ];
  const copy = structuredClone(input);
  mergeRanges(input);
  assert.deepEqual(input, copy);
});
