import assert from "node:assert/strict";
import { test } from "node:test";
import { codeSpan } from "./code-span.ts";

test("codeSpan fences past the backticks in the text", () => {
  for (const [text, span] of [
    ["ls", "`ls`"],
    ["a `b` c", "``a `b` c``"],
    ["`x``", "``` `x`` ```"],
  ] as const) {
    assert.equal(codeSpan(text), span);
  }
});
