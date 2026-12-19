import assert from "node:assert/strict";
import { test } from "node:test";
import { cancelOrder, placeOrder } from "../src/order.ts";
import { OutOfStockError, Stock } from "../src/stock.ts";

test("reserving reduces what is available", () => {
  const stock = new Stock();
  stock.receive("mug", 3);
  stock.reserve("mug", 2);
  assert.equal(stock.available("mug"), 1);
});

test("refuses more than is on hand", () => {
  const stock = new Stock();
  stock.receive("mug", 1);
  assert.throws(() => stock.reserve("mug", 2), OutOfStockError);
});

test("an order reserves every line, and cancelling gives it back", () => {
  const stock = new Stock();
  stock.receive("mug", 2);
  stock.receive("tea", 2);
  const lines = [
    { sku: "mug", quantity: 1 },
    { sku: "tea", quantity: 2 },
  ];
  placeOrder(stock, lines);
  assert.equal(stock.available("tea"), 0);
  cancelOrder(stock, lines);
  assert.equal(stock.available("tea"), 2);
});
