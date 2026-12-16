import assert from "node:assert/strict";
import { test } from "node:test";
import { lineHunks } from "./line-hunks.ts";

const from = ["a", "}", "b"];
const to = ["a", "}", "x", "}", "b"];

test("an insertion between repeated lines has one place without a preference", () => {
  assert.deepEqual(lineHunks(from, to), [{ oldStart: 2, oldCount: 0, newStart: 2, newCount: 2 }]);
});

test("an insertion slides to the place that holds the preferred lines", () => {
  assert.deepEqual(lineHunks(from, to, { to: new Set([1, 2]) }), [{ oldStart: 1, oldCount: 0, newStart: 1, newCount: 2 }]);
});

test("a removal slides to the place that holds the preferred lines", () => {
  assert.deepEqual(lineHunks(to, from, { from: new Set([1, 2]) }), [{ oldStart: 1, oldCount: 2, newStart: 1, newCount: 0 }]);
});

test("a run keeps its place when no other place holds more preferred lines", () => {
  assert.deepEqual(lineHunks(from, to, { to: new Set([0]) }), lineHunks(from, to));
});

test("a replacement gives one hunk", () => {
  assert.deepEqual(lineHunks(["a", "b", "c"], ["a", "B", "c"]), [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }]);
});
