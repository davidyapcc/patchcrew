import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, weekday } from "../src/dates.ts";
import { applyExceptions } from "../src/exceptions.ts";

test("adds days across a month end", () => {
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
});

test("knows the weekday", () => {
  assert.equal(weekday("2026-12-07"), 1);
});

test("drops cancelled dates", () => {
  assert.deepEqual(applyExceptions(["2026-12-07", "2026-12-09"], { cancelled: ["2026-12-07"] }), [
    "2026-12-09",
  ]);
});
