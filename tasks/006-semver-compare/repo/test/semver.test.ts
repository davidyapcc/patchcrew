import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, sortVersions } from "../src/semver.ts";

test("equal versions", () => {
  assert.equal(compareVersions("1.2.3", "1.2.3"), 0);
});

test("a release is newer than its pre-release", () => {
  assert.equal(compareVersions("1.0.0", "1.0.0-beta"), 1);
  assert.equal(compareVersions("1.0.0-beta", "1.0.0"), -1);
});

test("sorts simple versions without changing the input", () => {
  const input = ["2.0.0", "1.0.0", "1.5.0"];
  assert.deepEqual(sortVersions(input), ["1.0.0", "1.5.0", "2.0.0"]);
  assert.deepEqual(input, ["2.0.0", "1.0.0", "1.5.0"]);
});
