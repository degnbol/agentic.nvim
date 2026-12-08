import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutUndefined } from "./object.ts";

test("withoutUndefined keeps null, false and 0", () => {
  assert.deepEqual(withoutUndefined({ a: undefined, b: null, c: false, d: 0 }), { b: null, c: false, d: 0 });
});
