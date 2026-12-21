import assert from "node:assert/strict";
import { test } from "node:test";
import { backoffDelay, jitteredDelay } from "../src/backoff.ts";

test("caps the delay", () => {
  assert.equal(backoffDelay(20, { baseMs: 100, maxMs: 5_000 }), 5_000);
});

test("jitter never goes below half the delay", () => {
  const options = { baseMs: 100, maxMs: 5_000 };
  assert.ok(jitteredDelay(2, options, () => 0) >= backoffDelay(2, options) / 2);
});
