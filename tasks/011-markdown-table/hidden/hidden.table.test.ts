import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeCell } from "../src/escape.ts";
import { toMarkdownTable } from "../src/table.ts";

test("escapes every pipe and line break", () => {
  assert.equal(escapeCell("a|b|c"), "a\\|b\\|c");
  assert.equal(escapeCell("one\ntwo\r\nthree"), "one<br>two<br>three");
});

test("columns are as wide as their widest cell", () => {
  assert.equal(
    toMarkdownTable(["Id", "Name"], [["1", "Wireless mouse"], ["22", "Pen"]]),
    [
      "| Id  | Name           |",
      "| --- | -------------- |",
      "| 1   | Wireless mouse |",
      "| 22  | Pen            |",
    ].join("\n"),
  );
});

test("missing cells are empty, and escaped cells are measured escaped", () => {
  assert.equal(
    toMarkdownTable(["A", "B"], [["x|y"]]),
    ["| A    | B   |", "| ---- | --- |", "| x\\|y |     |"].join("\n"),
  );
});
