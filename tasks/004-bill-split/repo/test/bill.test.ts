import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCents } from "../src/format.ts";
import { parseAmount } from "../src/parse.ts";
import { splitEvenly } from "../src/split.ts";

test("parses whole ringgit", () => {
  assert.equal(parseAmount("12"), 1200);
});

test("rejects text that is not an amount", () => {
  assert.throws(() => parseAmount("abc"));
});

test("splits an even total evenly", () => {
  assert.deepEqual(splitEvenly(900, 3), [300, 300, 300]);
});

test("formats cents", () => {
  assert.equal(formatCents(1999), "RM 19.99");
});
