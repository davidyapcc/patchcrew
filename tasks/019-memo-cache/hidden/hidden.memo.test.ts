import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "../src/client.ts";
import { cacheKey } from "../src/keys.ts";
import { memoize } from "../src/memo.ts";
import { TtlCache } from "../src/ttl-cache.ts";

test("different arguments never share a result", async () => {
  const client = createClient(async (productId, currency) => ({
    productId,
    currency,
    cents: currency === "MYR" ? 450 : 100,
  }));
  assert.equal((await client.getProduct("p1", "MYR")).cents, 450);
  assert.equal((await client.getProduct("p1", "USD")).cents, 100);
  assert.notEqual(cacheKey(["a", 1]), cacheKey(["a", "1"]));
  assert.equal(cacheKey(["a", 1]), cacheKey(["a", 1]));
});

test("a failed call is not cached, but pending calls are shared", async () => {
  let calls = 0;
  const flaky = memoize(async (id: string) => {
    calls++;
    if (calls === 1) throw new Error("upstream 503");
    return `ok ${id}`;
  }, { ttlMs: 60_000 });
  const first = flaky("x");
  const second = flaky("x");
  await assert.rejects(first, /503/);
  await assert.rejects(second, /503/);
  assert.equal(calls, 1);
  assert.equal(await flaky("x"), "ok x");
  assert.equal(await flaky("x"), "ok x");
  assert.equal(calls, 2);
});

test("an entry expires exactly at its TTL", async () => {
  let now = 0;
  const cache = new TtlCache<string>(1000, () => now);
  cache.set("a", "x");
  now = 1000;
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.size, 0);

  let calls = 0;
  const lookup = memoize(async () => ++calls, { ttlMs: 1000, clock: () => now });
  now = 5000;
  await lookup();
  now = 6000;
  assert.equal(await lookup(), 2);
});
