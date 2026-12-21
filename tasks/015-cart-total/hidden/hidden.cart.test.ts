import assert from "node:assert/strict";
import { test } from "node:test";
import { cartTotal } from "../src/cart.ts";
import { applyDiscount } from "../src/discount.ts";
import { taxCents } from "../src/tax.ts";

test("percentage discounts round to the nearest cent", () => {
  assert.equal(applyDiscount(1999, "SAVE10"), 1799);
  assert.equal(applyDiscount(1994, "SAVE10"), 1795);
});

test("a fixed discount never goes below zero", () => {
  assert.equal(applyDiscount(300, "FIVEOFF"), 0);
  assert.equal(applyDiscount(1200, "FIVEOFF"), 700);
});

test("tax rounds to the nearest cent, halves up", () => {
  assert.equal(taxCents(1075), 65);
  assert.equal(taxCents(1799), 108);
  assert.equal(taxCents(1000), 60);
});

test("discount first, then tax on the discounted amount", () => {
  assert.equal(cartTotal([{ priceCents: 1999, quantity: 1 }], "SAVE10"), 1907);
  assert.equal(cartTotal([{ priceCents: 300, quantity: 1 }], "FIVEOFF"), 0);
  assert.equal(cartTotal([{ priceCents: 600, quantity: 2 }], "FIVEOFF"), 742);
});
