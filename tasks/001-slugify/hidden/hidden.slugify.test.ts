import assert from "node:assert/strict";
import { test } from "node:test";
import { slugify } from "../src/slugify.ts";

test("removes accents", () => {
  assert.equal(slugify("Crème Brûlée"), "creme-brulee");
});

test("collapses runs of separators", () => {
  assert.equal(slugify("a -- b__c"), "a-b-c");
});

test("trims dashes at both ends", () => {
  assert.equal(slugify("  Crème Brûlée -- Recipe "), "creme-brulee-recipe");
});

test("keeps digits", () => {
  assert.equal(slugify("Top 10 Tips!"), "top-10-tips");
});

test("returns an empty string when nothing is left", () => {
  assert.equal(slugify(" -- "), "");
});
