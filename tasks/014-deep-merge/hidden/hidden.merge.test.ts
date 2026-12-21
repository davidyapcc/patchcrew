import assert from "node:assert/strict";
import { test } from "node:test";
import { deepMerge } from "../src/merge.ts";

test("arrays replace, as copies", () => {
  const tags = ["z"];
  const merged = deepMerge({ tags: ["a", "b", "c"], nested: { list: [1, 2] } }, { tags, nested: { list: [3] } });
  assert.deepEqual(merged, { tags: ["z"], nested: { list: [3] } });
  assert.ok(Array.isArray(merged.tags));
  assert.notEqual(merged.tags, tags);
});

test("an object does not merge into an array, or the other way", () => {
  assert.deepEqual(deepMerge({ a: [1] }, { a: { x: 1 } }), { a: { x: 1 } });
  assert.deepEqual(deepMerge({ a: { x: 1 } }, { a: [1] }), { a: [1] });
});

test("skips __proto__, constructor and prototype at every level", () => {
  const evil = JSON.parse('{"__proto__": {"admin": true}, "nested": {"__proto__": {"admin": true}}, "constructor": {"prototype": {"admin": true}}}');
  const merged = deepMerge({ nested: {} }, evil);
  assert.equal(Object.getPrototypeOf(merged), Object.prototype);
  assert.equal((merged as { admin?: unknown }).admin, undefined);
  assert.equal((merged.nested as { admin?: unknown }).admin, undefined);
  assert.equal(Object.hasOwn(merged, "constructor"), false);
  assert.equal(({} as { admin?: unknown }).admin, undefined);
});
