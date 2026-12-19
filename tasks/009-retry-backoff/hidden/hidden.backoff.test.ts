import assert from "node:assert/strict";
import { test } from "node:test";
import { backoffDelay, jitteredDelay } from "../src/backoff.ts";

const options = { baseMs: 100, maxMs: 10_000 };

test("the first retry waits the base delay, then it doubles", () => {
  assert.deepEqual(
    [1, 2, 3, 4].map((a) => backoffDelay(a, options)),
    [100, 200, 400, 800],
  );
  assert.equal(backoffDelay(2, { ...options, factor: 3 }), 300);
});

test("jitter stays between half the delay and the delay", () => {
  assert.equal(jitteredDelay(3, options, () => 0), 200);
  assert.ok(jitteredDelay(3, options, () => 0.999_999) < 400);
  assert.ok(jitteredDelay(3, options, () => 0.999_999) >= 399);
});

test("rejects attempts below 1 or fractional", () => {
  assert.throws(() => backoffDelay(0, options), RangeError);
  assert.throws(() => backoffDelay(1.5, options), RangeError);
});
