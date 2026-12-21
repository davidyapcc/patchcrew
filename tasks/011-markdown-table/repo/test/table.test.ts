import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeCell } from "../src/escape.ts";
import { toMarkdownTable } from "../src/table.ts";

test("leaves plain text alone", () => {
  assert.equal(escapeCell("plain"), "plain");
});

test("renders a simple table", () => {
  assert.equal(
    toMarkdownTable(["Name", "Qty"], [["ab", "1"]]),
    ["| Name | Qty |", "| ---- | --- |", "| ab   | 1   |"].join("\n"),
  );
});
