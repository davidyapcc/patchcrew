import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, sortVersions } from "../src/semver.ts";

test("compares version parts as numbers", () => {
  assert.equal(compareVersions("1.10.0", "1.9.0"), 1);
  assert.equal(compareVersions("1.2.10", "1.2.9"), 1);
  assert.equal(compareVersions("10.0.0", "9.99.99"), 1);
  assert.deepEqual(sortVersions(["1.10.0", "1.9.0", "1.2.0"]), ["1.2.0", "1.9.0", "1.10.0"]);
});

test("orders pre-releases by semver rules", () => {
  assert.equal(compareVersions("2.0.0-beta.10", "2.0.0-beta.2"), 1);
  assert.equal(compareVersions("2.0.0-rc-1", "2.0.0-rc-2"), -1);
  assert.deepEqual(
    sortVersions([
      "1.0.0", "1.0.0-rc.1", "1.0.0-beta.11", "1.0.0-beta.2", "1.0.0-beta",
      "1.0.0-alpha.beta", "1.0.0-alpha.1", "1.0.0-alpha",
    ]),
    [
      "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2",
      "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0",
    ],
  );
});

test("equal versions compare as 0", () => {
  assert.equal(compareVersions("3.1.4", "3.1.4"), 0);
  assert.equal(compareVersions("3.1.4-rc.1", "3.1.4-rc.1"), 0);
});
