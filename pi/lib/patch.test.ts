import assert from "node:assert/strict";
import { test } from "node:test";
import { changedLines } from "./patch.ts";

test("changedLines gives the new-file numbers of added lines across hunks", () => {
  const patch = [
    "Index: a.zsh",
    "===================================================================",
    "--- a.zsh",
    "+++ a.zsh",
    "@@ -1,4 +1,5 @@",
    " one",
    "-two",
    "+TWO",
    "+two and a half",
    " three",
    " four",
    "@@ -10,3 +11,3 @@",
    " ten",
    "-eleven",
    "+ELEVEN",
    " twelve",
    "",
  ].join("\n");
  assert.deepEqual([...changedLines(patch)].sort((a, b) => a - b), [2, 3, 12]);
});

test("changedLines is empty for a patch that only deletes", () => {
  const patch = ["--- a.zsh", "+++ a.zsh", "@@ -1,3 +1,2 @@", " one", "-two", " three", ""].join("\n");
  assert.equal(changedLines(patch).size, 0);
});

test("changedLines skips the no-newline marker", () => {
  const patch = ["--- a", "+++ a", "@@ -1 +1 @@", "-x", "\\ No newline at end of file", "+y", "\\ No newline at end of file", ""].join("\n");
  assert.deepEqual([...changedLines(patch)], [1]);
});
