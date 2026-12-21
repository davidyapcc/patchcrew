import assert from "node:assert/strict";
import { test } from "node:test";
import { pageLinks } from "../src/links.ts";
import { paginate } from "../src/paginate.ts";

test("rejects a page size that is not a positive integer", () => {
  assert.throws(() => paginate([1, 2, 3], 1, 0), RangeError);
});

test("counts pages", () => {
  assert.equal(paginate([1, 2, 3, 4, 5], 1, 2).totalPages, 3);
});

test("links from a middle page", () => {
  assert.deepEqual(pageLinks(2, 3), { prev: 1, next: 3 });
  assert.equal(pageLinks(1, 3).prev, null);
});
