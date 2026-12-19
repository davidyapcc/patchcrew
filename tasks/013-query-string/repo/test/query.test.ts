import assert from "node:assert/strict";
import { test } from "node:test";
import { parseQuery } from "../src/parse.ts";
import { stringifyQuery } from "../src/stringify.ts";

test("parses simple pairs", () => {
  assert.deepEqual(parseQuery("?a=1&b=2"), { a: "1", b: "2" });
  assert.deepEqual(parseQuery(""), {});
});

test("decodes percent escapes", () => {
  assert.deepEqual(parseQuery("name=J%C3%BCrgen"), { name: "Jürgen" });
});

test("stringifies simple pairs", () => {
  assert.equal(stringifyQuery({ a: "1", b: 2 }), "a=1&b=2");
});
