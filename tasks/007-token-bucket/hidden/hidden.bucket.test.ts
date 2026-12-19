import assert from "node:assert/strict";
import { test } from "node:test";
import { TokenBucket } from "../src/bucket.ts";

test("refills continuously under frequent calls", () => {
  let now = 0;
  const bucket = new TokenBucket(5, 1, () => now);
  for (let i = 0; i < 5; i++) assert.equal(bucket.tryTake(), true);
  now += 500;
  assert.equal(bucket.tryTake(), false);
  now += 500;
  assert.equal(bucket.tryTake(), true);
  now += 250;
  assert.equal(bucket.available(), 0.25);
});

test("never holds more than its capacity", () => {
  let now = 0;
  const bucket = new TokenBucket(5, 2, () => now);
  bucket.tryTake(5);
  now += 60 * 60 * 1000;
  assert.equal(bucket.available(), 5);
  assert.equal(bucket.tryTake(6), false);
  assert.equal(bucket.tryTake(5), true);
});
