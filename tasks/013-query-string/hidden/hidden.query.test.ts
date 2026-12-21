import assert from "node:assert/strict";
import { test } from "node:test";
import { parseQuery } from "../src/parse.ts";
import { stringifyQuery } from "../src/stringify.ts";

test("parses repeated keys, plus signs, values with = and bare keys", () => {
  assert.deepEqual(parseQuery("?tag=a&tag=b&q=hello+world&token=abc=def&flag"), {
    tag: ["a", "b"],
    q: "hello world",
    token: "abc=def",
    flag: "",
  });
  assert.deepEqual(parseQuery("x=%2B1"), { x: "+1" });
});

test("stringifies with encoding, repeated keys, and no undefined", () => {
  assert.equal(
    stringifyQuery({ q: "a&b c", tag: ["x", "y"], page: 2, skip: undefined }),
    "q=a%26b%20c&tag=x&tag=y&page=2",
  );
});

test("round-trips", () => {
  const query = { "a b": "1+2=3", tag: ["x&y", "z"] };
  assert.deepEqual(parseQuery(stringifyQuery(query)), query);
});
