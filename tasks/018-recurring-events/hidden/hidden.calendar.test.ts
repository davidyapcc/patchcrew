import assert from "node:assert/strict";
import { test } from "node:test";
import { agenda, occurrences, type Series } from "../src/calendar.ts";
import { applyExceptions } from "../src/exceptions.ts";
import { expandWeekly } from "../src/recurrence.ts";

const standup: Series = {
  title: "standup",
  rule: { start: "2026-12-07", weekdays: [3, 1], until: "2026-12-16" },
};

test("the first week counts and until is inclusive", () => {
  assert.deepEqual(expandWeekly(standup.rule), [
    "2026-12-07",
    "2026-12-09",
    "2026-12-14",
    "2026-12-16",
  ]);
});

test("a series starting mid-week skips earlier weekdays of that week", () => {
  assert.deepEqual(expandWeekly({ start: "2026-12-08", weekdays: [1, 3], until: "2026-12-14" }), [
    "2026-12-09",
    "2026-12-14",
  ]);
});

test("a moved occurrence shows once, on its new day, in order", () => {
  const dates = applyExceptions(expandWeekly(standup.rule), {
    moved: [{ from: "2026-12-09", to: "2026-12-10" }],
  });
  assert.deepEqual(dates, ["2026-12-07", "2026-12-10", "2026-12-14", "2026-12-16"]);
});

test("ranges include both ends", () => {
  assert.deepEqual(occurrences(standup, "2026-12-09", "2026-12-14"), ["2026-12-09", "2026-12-14"]);
});

test("agenda merges series in date order", () => {
  const review: Series = {
    title: "review",
    rule: { start: "2026-12-07", weekdays: [2], until: "2026-12-31" },
    exceptions: { cancelled: ["2026-12-08"] },
  };
  assert.deepEqual(agenda([standup, review], "2026-12-07", "2026-12-15"), [
    "2026-12-07 standup",
    "2026-12-09 standup",
    "2026-12-14 standup",
    "2026-12-15 review",
  ]);
});
