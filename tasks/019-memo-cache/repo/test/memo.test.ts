import assert from "node:assert/strict";
import { test } from "node:test";
import { memoize } from "../src/memo.ts";
import { TtlCache } from "../src/ttl-cache.ts";

test("a repeated call is served from the cache", async () => {
  let calls = 0;
  const double = memoize(async (n: number) => {
    calls++;
    return n * 2;
  }, { ttlMs: 1000 });
  assert.equal(await double(2), 4);
  assert.equal(await double(2), 4);
  assert.equal(calls, 1);
});

test("an entry is there before it expires", () => {
  let now = 0;
  const cache = new TtlCache<string>(1000, () => now);
  cache.set("a", "x");
  now = 999;
  assert.equal(cache.get("a"), "x");
});
