import assert from "node:assert/strict";
import { test } from "node:test";
import { LruCache } from "../src/lru.ts";

test("get makes a key the most recently used", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.get("a");
  cache.set("c", 3);
  assert.equal(cache.has("a"), true);
  assert.equal(cache.has("b"), false);
  assert.equal(cache.has("c"), true);
});

test("overwriting a key makes it the most recently used", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("a", 10);
  cache.set("c", 3);
  assert.equal(cache.get("a"), 10);
  assert.equal(cache.has("b"), false);
});

test("never grows past its capacity", () => {
  const cache = new LruCache<number, number>(3);
  for (let i = 0; i < 10; i++) cache.set(i, i);
  assert.equal(cache.size, 3);
  assert.deepEqual([cache.has(7), cache.has(8), cache.has(9)], [true, true, true]);
});

test("reading a missing key changes nothing", () => {
  const cache = new LruCache<string, number>(1);
  cache.set("a", 1);
  assert.equal(cache.get("zzz"), undefined);
  assert.equal(cache.size, 1);
});
