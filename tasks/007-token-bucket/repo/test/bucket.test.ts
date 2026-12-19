import assert from "node:assert/strict";
import { test } from "node:test";
import { TokenBucket } from "../src/bucket.ts";

test("starts full", () => {
  const bucket = new TokenBucket(3, 1, () => 0);
  assert.equal(bucket.available(), 3);
});

test("refuses when empty and refills over whole seconds", () => {
  let now = 0;
  const bucket = new TokenBucket(2, 1, () => now);
  assert.equal(bucket.tryTake(2), true);
  assert.equal(bucket.tryTake(), false);
  now += 2000;
  assert.equal(bucket.tryTake(2), true);
});
