import assert from "node:assert/strict";
import { test } from "node:test";
import { Emitter } from "../src/emitter.ts";

test("calls listeners with the arguments", () => {
  const emitter = new Emitter();
  const seen: unknown[] = [];
  emitter.on("add", (a, b) => seen.push(a, b));
  assert.equal(emitter.emit("add", 1, 2), 1);
  assert.deepEqual(seen, [1, 2]);
});

test("the function on() returns removes the listener", () => {
  const emitter = new Emitter();
  const off = emitter.on("x", () => {});
  off();
  assert.equal(emitter.emit("x"), 0);
});

test("a single once listener fires once", () => {
  const emitter = new Emitter();
  let count = 0;
  emitter.once("x", () => count++);
  emitter.emit("x");
  emitter.emit("x");
  assert.equal(count, 1);
});
