import assert from "node:assert/strict";
import { test } from "node:test";
import { deepFreeze, withoutUndefined } from "./object.ts";

test("withoutUndefined keeps null, false and 0", () => {
  assert.deepEqual(withoutUndefined({ a: undefined, b: null, c: false, d: 0 }), { b: null, c: false, d: 0 });
});

test("deepFreeze freezes nested objects and arrays", () => {
  const value = deepFreeze({ a: { b: [{ c: 1 }] } });
  assert.ok(Object.isFrozen(value) && Object.isFrozen(value.a) && Object.isFrozen(value.a.b) && Object.isFrozen(value.a.b[0]));
});
