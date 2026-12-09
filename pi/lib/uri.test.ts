import assert from "node:assert/strict";
import { test } from "node:test";
import { safeDecode } from "./uri.ts";

test("safeDecode decodes escapes, and keeps a text with a malformed escape", () => {
  assert.equal(safeDecode("a%20b%2Fc"), "a b/c");
  assert.equal(safeDecode("50%.csv"), "50%.csv");
});
