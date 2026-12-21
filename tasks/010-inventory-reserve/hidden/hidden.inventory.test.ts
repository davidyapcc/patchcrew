import assert from "node:assert/strict";
import { test } from "node:test";
import { placeOrder } from "../src/order.ts";
import { OutOfStockError, Stock } from "../src/stock.ts";

test("two orders cannot reserve the same last unit", () => {
  const stock = new Stock();
  stock.receive("mug", 1);
  stock.reserve("mug", 1);
  assert.throws(() => stock.reserve("mug", 1), OutOfStockError);
  assert.equal(stock.reserved("mug"), 1);
  assert.equal(stock.available("mug"), 0);
});

test("a refused order leaves every reservation as it was", () => {
  const stock = new Stock();
  stock.receive("mug", 5);
  stock.receive("tea", 1);
  stock.reserve("mug", 1);
  assert.throws(
    () =>
      placeOrder(stock, [
        { sku: "mug", quantity: 2 },
        { sku: "tea", quantity: 1 },
        { sku: "tea", quantity: 1 },
      ]),
    OutOfStockError,
  );
  assert.equal(stock.reserved("mug"), 1);
  assert.equal(stock.reserved("tea"), 0);
  assert.equal(stock.available("mug"), 4);
});
