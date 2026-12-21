import assert from "node:assert/strict";
import { test } from "node:test";
import { deepMerge } from "../src/merge.ts";

test("merges nested objects", () => {
  assert.deepEqual(
    deepMerge({ db: { host: "localhost", port: 5432 }, debug: false }, { db: { port: 6543 }, debug: true }),
    { db: { host: "localhost", port: 6543 }, debug: true },
  );
});

test("does not change its inputs", () => {
  const target = { db: { port: 1 } };
  const source = { db: { port: 2 } };
  deepMerge(target, source);
  assert.deepEqual(target, { db: { port: 1 } });
  assert.deepEqual(source, { db: { port: 2 } });
});
