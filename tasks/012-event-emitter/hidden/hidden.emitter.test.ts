import assert from "node:assert/strict";
import { test } from "node:test";
import { Emitter } from "../src/emitter.ts";

test("a once listener does not make the next one miss the event", () => {
  const emitter = new Emitter();
  const calls: string[] = [];
  emitter.once("save", () => calls.push("a"));
  emitter.once("save", () => calls.push("b"));
  emitter.on("save", () => calls.push("c"));
  assert.equal(emitter.emit("save"), 3);
  assert.deepEqual(calls, ["a", "b", "c"]);
  assert.equal(emitter.emit("save"), 1);
  assert.deepEqual(calls, ["a", "b", "c", "c"]);
});

test("off removes a once listener before it fires", () => {
  const emitter = new Emitter();
  let fired = false;
  const listener = () => {
    fired = true;
  };
  emitter.once("ready", listener);
  emitter.off("ready", listener);
  assert.equal(emitter.emit("ready"), 0);
  assert.equal(fired, false);
});

test("listeners added during an emit wait for the next one", () => {
  const emitter = new Emitter();
  const calls: string[] = [];
  emitter.on("tick", () => {
    calls.push("first");
    emitter.on("tick", () => calls.push("late"));
  });
  emitter.emit("tick");
  assert.deepEqual(calls, ["first"]);
});
