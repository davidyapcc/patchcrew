import assert from "node:assert/strict";
import { test } from "node:test";
import { formatReport } from "../src/format.ts";
import { parseLine } from "../src/parse.ts";
import { buildReport } from "../src/report.ts";

test("parses a one-word line", () => {
  const entry = parseLine("2026-12-21T03:04:05.000Z INFO started");
  assert.equal(entry?.level, "info");
  assert.equal(entry?.message, "started");
});

test("skips lines that are not log lines", () => {
  assert.equal(parseLine("hello"), undefined);
  assert.equal(parseLine("2026-12-21T03:04:05.000Z LOUD noise"), undefined);
});

test("formats a report", () => {
  const report = buildReport("2026-12-21T03:04:05.000Z INFO started");
  assert.match(formatReport(report), /INFO  started/);
});
