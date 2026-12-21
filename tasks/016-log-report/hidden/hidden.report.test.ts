import assert from "node:assert/strict";
import { test } from "node:test";
import { filterEntries } from "../src/filter.ts";
import { atLeast } from "../src/levels.ts";
import { parseLine } from "../src/parse.ts";
import { buildReport } from "../src/report.ts";
import { perMinute } from "../src/summary.ts";

const LOG = [
  "2026-12-20T03:04:10.000Z INFO user signed in",
  "2026-12-21T03:04:05.000Z WARN db timeout after 30s",
  "2026-12-21T03:04:30.000Z ERROR payment provider returned 502",
  "2026-12-21T03:05:00.000Z DEBUG cache hit for key a:b",
].join("\n");

test("keeps the whole message", () => {
  assert.equal(
    parseLine("2026-12-21T03:04:05.000Z WARN db timeout after 30s")?.message,
    "db timeout after 30s",
  );
  assert.equal(parseLine("2026-12-21T03:04:05.000Z INFO a:b = 1")?.message, "a:b = 1");
});

test("orders levels by severity", () => {
  assert.equal(atLeast("warn", "error"), false);
  assert.equal(atLeast("error", "warn"), true);
  assert.equal(atLeast("info", "debug"), true);
  assert.equal(atLeast("debug", "info"), false);
  assert.equal(atLeast("warn", "warn"), true);
});

test("minLevel error keeps only errors", () => {
  const report = buildReport(LOG, { minLevel: "error" });
  assert.deepEqual(
    report.entries.map((e) => e.message),
    ["payment provider returned 502"],
  );
});

test("since is inclusive", () => {
  const entries = buildReport(LOG).entries;
  const kept = filterEntries(entries, { since: new Date("2026-12-21T03:04:05.000Z") });
  assert.equal(kept.length, 3);
});

test("counts per UTC minute, keeping days apart", () => {
  const counts = perMinute(buildReport(LOG).entries);
  assert.deepEqual(
    [...counts],
    [
      ["2026-12-20T03:04", 1],
      ["2026-12-21T03:04", 2],
      ["2026-12-21T03:05", 1],
    ],
  );
});
