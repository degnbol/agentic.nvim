import assert from "node:assert/strict";
import { test } from "node:test";
import { editParts } from "./edits.ts";

const text = "a\nb\nc\nd\ne\n";

test("editParts gives the lines each replacement spans and whether it only inserts", () => {
  assert.deepEqual(editParts(text, [{ oldText: "b\nc\n", newText: "x" }]), [{ range: [2, 3], insertsOnly: false }]);
  assert.deepEqual(editParts(text, [{ oldText: "d", newText: "d\nnew" }]), [{ range: [4, 4], insertsOnly: true }]);
  assert.deepEqual(editParts("x\nx\n", [{ oldText: "x", newText: "y" }]), [{ range: undefined, insertsOnly: false }]);
  assert.deepEqual(editParts(text, [{ oldText: "zz", newText: "y" }]), [{ range: undefined, insertsOnly: false }]);
});
