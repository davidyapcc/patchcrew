import assert from "node:assert/strict";
import { test } from "node:test";
import { pageLinks } from "../src/links.ts";
import { paginate } from "../src/paginate.ts";

const items = Array.from({ length: 25 }, (_, i) => i + 1);

test("page 1 is the first page", () => {
  assert.deepEqual(paginate(items, 1, 10), {
    items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    page: 1,
    totalPages: 3,
  });
  assert.deepEqual(paginate(items, 3, 10).items, [21, 22, 23, 24, 25]);
});

test("an empty list has one empty page", () => {
  assert.deepEqual(paginate([], 1, 10), { items: [], page: 1, totalPages: 1 });
});

test("rejects pages out of range", () => {
  assert.throws(() => paginate(items, 0, 10), RangeError);
  assert.throws(() => paginate(items, 4, 10), RangeError);
  assert.throws(() => paginate(items, 1.5, 10), RangeError);
});

test("the last page has no next link", () => {
  assert.deepEqual(pageLinks(3, 3), { prev: 2, next: null });
  assert.deepEqual(pageLinks(1, 1), { prev: null, next: null });
});
