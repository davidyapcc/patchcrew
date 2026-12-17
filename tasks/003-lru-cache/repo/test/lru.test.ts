import assert from "node:assert/strict";
import { test } from "node:test";
import { LruCache } from "../src/lru.ts";

test("stores and returns values", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  assert.equal(cache.get("a"), 1);
  assert.equal(cache.size, 1);
});

test("rejects a zero capacity", () => {
  assert.throws(() => new LruCache(0), RangeError);
});
