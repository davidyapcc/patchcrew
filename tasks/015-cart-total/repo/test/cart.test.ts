import assert from "node:assert/strict";
import { test } from "node:test";
import { cartTotal } from "../src/cart.ts";
import { applyDiscount } from "../src/discount.ts";
import { taxCents } from "../src/tax.ts";

test("adds tax to a cart without a code", () => {
  assert.equal(cartTotal([{ priceCents: 1000, quantity: 2 }]), 2120);
});

test("tax on a round amount", () => {
  assert.equal(taxCents(1000), 60);
});

test("rejects an unknown code", () => {
  assert.throws(() => applyDiscount(1000, "FREE"));
});
